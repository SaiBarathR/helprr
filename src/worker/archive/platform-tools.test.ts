import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ active: {} as Record<string, string | null>, broken: new Set<string>() }));
vi.mock('./tools', () => ({
  KNOWN_GOOD: { ytdlp: '2.0', td: '1.5', ytdlpYoutube: '2.0' },
  activeVersion: async (tool: string) => mocks.active[tool] ?? null,
  ensureTools: vi.fn(async (pins: Record<string, string>, [tool]: string[]) => {
    const wanted = pins[tool] ?? { ytdlp: '2.0', td: '1.5', ytdlpYoutube: '2.0' }[tool]!;
    if (mocks.active[tool] === wanted) return false;
    if (mocks.broken.has(wanted)) throw new Error('GitHub release lookup failed (404)');
    mocks.active[tool] = wanted;
    return true;
  }),
}));

import { PlatformTools } from './platform-tools';
import { ensureTools } from './tools';

const clearPause = vi.fn(async () => {});
const onError = vi.fn();
const twitch = () => new PlatformTools(['ytdlp', 'td'], clearPause, onError);
const youtube = () => new PlatformTools(['ytdlpYoutube'], clearPause, onError);

beforeEach(() => {
  vi.useFakeTimers();
  mocks.active = {};
  mocks.broken = new Set();
  vi.clearAllMocks();
});
afterEach(() => vi.useRealTimers());

describe('the tools of one platform', () => {
  it('survives a start on which nothing can be installed, and names what failed', async () => {
    mocks.broken = new Set(['2.0', '1.5']);
    const tools = twitch();
    await tools.ensure({});
    expect(tools.failed).toEqual({ ytdlp: '2.0', td: '1.5' });
    expect(await tools.usable()).toBe(false);
    expect(onError).toHaveBeenCalledTimes(2);
    expect(clearPause).not.toHaveBeenCalled();
  });

  it('keeps working with the older version when a pin cannot be installed, and still installs the other tool', async () => {
    mocks.active = { ytdlp: '1.9' };
    mocks.broken.add('9.9');
    const tools = twitch();
    await tools.ensure({ ytdlp: '9.9' });
    expect(tools.failed).toEqual({ ytdlp: '9.9' });
    expect(mocks.active).toEqual({ ytdlp: '1.9', td: '1.5' });
    expect(await tools.usable()).toBe(true);
  });

  it("is not moved by the other platform's pin, good or bad", async () => {
    mocks.broken.add('9.9');
    const [one, other] = [twitch(), youtube()];
    await one.ensure({});
    await other.ensure({});
    const pins = { ytdlp: '9.9' };
    expect([one.due(pins), other.due(pins)]).toEqual([true, false]);
    await one.ensure(pins);
    expect(other.failed).toEqual({});
    expect(await other.usable()).toBe(true);
  });

  it('tries a failed version again after half an hour, not on every tick', async () => {
    mocks.broken.add('2.0');
    const tools = twitch();
    await tools.ensure({});
    expect(tools.due({})).toBe(false);
    vi.advanceTimersByTime(29 * 60_000);
    expect(tools.due({})).toBe(false);
    vi.advanceTimersByTime(2 * 60_000);
    expect(tools.due({})).toBe(true);

    mocks.broken.clear();
    await tools.ensure({});
    expect(tools.failed).toEqual({});
    vi.advanceTimersByTime(3_600_000);
    expect(tools.due({})).toBe(false);
    // The tool arrived after all, so a pause gets another go.
    expect(clearPause).toHaveBeenCalledTimes(1);
  });

  it('tries a new pin at once, and only once', async () => {
    mocks.active = { ytdlp: '2.0', td: '1.5' };
    const tools = twitch();
    await tools.ensure({});
    expect(tools.due({})).toBe(false);
    mocks.broken.add('9.9');
    expect(tools.due({ ytdlp: '9.9' })).toBe(true);
    await tools.ensure({ ytdlp: '9.9' });
    expect(tools.due({ ytdlp: '9.9' })).toBe(false);
    // Corrected.
    expect(tools.due({ ytdlp: '1.8' })).toBe(true);
  });

  it('ends the pause at the next check when the database was away, without asking GitHub again', async () => {
    clearPause.mockRejectedValueOnce(new Error('database away'));
    const tools = youtube();
    await tools.ensure({});
    expect(await tools.usable()).toBe(true);
    expect(tools.due({})).toBe(true);
    await tools.ensure({});
    expect(clearPause).toHaveBeenCalledTimes(2);
    expect(await vi.mocked(ensureTools).mock.results[1].value).toBe(false);
    expect(tools.due({})).toBe(false);
  });

  it('ends a pause for a new pin even when that version is already in place, but not on a plain start', async () => {
    mocks.active = { ytdlp: '2.0', td: '1.5' };
    const tools = twitch();
    await tools.ensure({});
    expect(clearPause).not.toHaveBeenCalled();
    await tools.ensure({ ytdlp: '2.0' });
    expect(clearPause).toHaveBeenCalledTimes(1);
    expect(ensureTools).toHaveBeenCalledTimes(4);
  });
});
