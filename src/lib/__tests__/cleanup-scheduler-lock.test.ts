import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/logger', () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));
vi.mock('@/lib/cleanup/queue-cleaner', () => ({
  loadQueueCleanerConfig: vi.fn(),
  runQueueCleanerCycle: vi.fn(),
}));
vi.mock('@/lib/cleanup/download-cleaner', () => ({
  loadDownloadCleanerConfig: vi.fn(),
  runDownloadCleanerCycle: vi.fn(),
}));

import {
  getSchedulerStatus,
  runDownloadCleanerExclusive,
  runQueueCleanerExclusive,
  startCleanupJobs,
  stopCleanupJobs,
} from '@/lib/cleanup/scheduler';
import { loadQueueCleanerConfig, runQueueCleanerCycle } from '@/lib/cleanup/queue-cleaner';
import { loadDownloadCleanerConfig, runDownloadCleanerCycle } from '@/lib/cleanup/download-cleaner';
import { withApiLogging } from '@/lib/api-logger';
import { currentRequestContext } from '@/lib/request-context';

describe('cleanup scheduler lock', () => {
  it('serializes manual callers through the scheduler execution slot', async () => {
    const order: string[] = [];
    let releaseFirst: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => { releaseFirst = resolve; });

    const first = runQueueCleanerExclusive(async () => {
      order.push('first-start');
      await gate;
      order.push('first-end');
      return 'first';
    });
    await Promise.resolve();

    const second = runQueueCleanerExclusive(async () => {
      order.push('second-start');
      return 'second';
    });
    await Promise.resolve();

    expect(order).toEqual(['first-start']);
    releaseFirst?.();
    await expect(Promise.all([first, second])).resolves.toEqual(['first', 'second']);
    expect(order).toEqual(['first-start', 'first-end', 'second-start']);
  });
});

describe('scheduled cleanup cycles', () => {
  afterEach(() => {
    stopCleanupJobs();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('start a minute later when the settings could not be read at startup', async () => {
    vi.useFakeTimers();
    const config = { enabled: true, intervalMinutes: 1, autoRunMode: 'enabled' };
    vi.mocked(loadQueueCleanerConfig).mockRejectedValueOnce(new Error("Can't reach database server")).mockResolvedValue(config as never);
    vi.mocked(loadDownloadCleanerConfig).mockResolvedValue({ ...config, enabled: false } as never);
    vi.mocked(runQueueCleanerCycle).mockResolvedValue({ decisions: [], succeeded: 0, failed: 0, warnings: [] } as never);

    await startCleanupJobs();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(runQueueCleanerCycle).toHaveBeenCalledTimes(1);
  });

  it('run as the cleanup scheduler, outside the request that started them', async () => {
    vi.useFakeTimers();
    const config = { enabled: true, intervalMinutes: 1, autoRunMode: 'enabled' };
    vi.mocked(loadQueueCleanerConfig).mockResolvedValue(config as never);
    vi.mocked(loadDownloadCleanerConfig).mockResolvedValue(config as never);
    const result = { decisions: [], succeeded: 0, failed: 0, warnings: [] };
    vi.mocked(runQueueCleanerCycle).mockResolvedValue(result as never);
    vi.mocked(runDownloadCleanerCycle).mockResolvedValue(result as never);
    // A real timer runs its callback in the async context it was created in.
    // Fake timers do not carry context, so record it at creation instead.
    const fakeSetInterval = globalThis.setInterval;
    const timerContexts: unknown[] = [];
    vi.spyOn(globalThis, 'setInterval').mockImplementation(((callback: () => void, ms: number) => {
      timerContexts.push(currentRequestContext());
      return fakeSetInterval(callback, ms);
    }) as typeof setInterval);

    // A config save restarts the timers from inside its own API request.
    const save = withApiLogging(async () => {
      await startCleanupJobs();
      return new Response(null, { status: 204 });
    });
    await save();
    await vi.advanceTimersByTimeAsync(60_000);

    const scheduled = {
      dryRun: false,
      triggeredBy: 'auto',
      actor: { id: null, username: 'system:cleanup-scheduler' },
    };
    expect(runQueueCleanerCycle).toHaveBeenCalledWith(scheduled);
    expect(runDownloadCleanerCycle).toHaveBeenCalledWith(scheduled);
    expect(timerContexts).toEqual([undefined, undefined]);
  });

  describe.each([
    ['queue', runQueueCleanerExclusive, runQueueCleanerCycle],
    ['download', runDownloadCleanerExclusive, runDownloadCleanerCycle],
  ] as const)('of the %s cleaner', (kind, exclusive, cycle) => {
    const MINUTE = 60_000;
    /** Holds the slot until the returned function is called. */
    const hold = (options?: { preview: boolean }) => {
      let release!: () => void;
      const done = exclusive(() => new Promise<void>((resolve) => { release = resolve; }), options);
      return async () => { release(); await done; };
    };
    const start = async () => {
      vi.useFakeTimers();
      const config = { enabled: true, intervalMinutes: 60, autoRunMode: 'enabled' };
      vi.mocked(loadQueueCleanerConfig).mockResolvedValue({ ...config, enabled: kind === 'queue' } as never);
      vi.mocked(loadDownloadCleanerConfig).mockResolvedValue({ ...config, enabled: kind === 'download' } as never);
      vi.mocked(cycle).mockReset().mockResolvedValue({ decisions: [], succeeded: 0, failed: 0, warnings: [] } as never);
      await startCleanupJobs();
    };
    const untilNextRun = () => getSchedulerStatus()[kind].nextRunAt! - Date.now();

    it('wait for a preview, one at a time, and keep the countdown', async () => {
      await start();
      await vi.advanceTimersByTimeAsync(59 * MINUTE);
      const endPreview = hold({ preview: true });
      await vi.advanceTimersByTimeAsync(2 * MINUTE);
      expect(cycle).not.toHaveBeenCalled();
      expect(untilNextRun()).toBe(59 * MINUTE);

      await endPreview();
      await vi.advanceTimersByTimeAsync(0);
      expect(cycle).toHaveBeenCalledTimes(1);
      expect(untilNextRun()).toBe(59 * MINUTE);
    });

    it('run once after a preview that outlasted two of them', async () => {
      await start();
      const endPreview = hold({ preview: true });
      await vi.advanceTimersByTimeAsync(125 * MINUTE);
      await endPreview();
      await vi.advanceTimersByTimeAsync(0);
      expect(cycle).toHaveBeenCalledTimes(1);
    });

    it('are skipped for another real run, and keep the countdown', async () => {
      await start();
      const endRun = hold();
      await vi.advanceTimersByTimeAsync(61 * MINUTE);
      expect(untilNextRun()).toBe(59 * MINUTE);
      await endRun();
      await vi.advanceTimersByTimeAsync(0);
      expect(cycle).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(59 * MINUTE);
      expect(cycle).toHaveBeenCalledTimes(1);
    });

    it('do not start after a preview when the cleaners were stopped meanwhile', async () => {
      await start();
      const endPreview = hold({ preview: true });
      await vi.advanceTimersByTimeAsync(61 * MINUTE);
      stopCleanupJobs();
      await endPreview();
      await vi.advanceTimersByTimeAsync(0);
      expect(cycle).not.toHaveBeenCalled();
    });
  });
});
