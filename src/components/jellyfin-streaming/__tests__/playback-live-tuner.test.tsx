// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { JellyfinItem } from '@/types/jellyfin';
import { ITEM, mountPlayback, type Harness } from './playback-restart-harness';

// Jellyfin counts the openings of a channel's stream and frees the tuner at
// zero. Each opening must be closed once: never, and the tuner stays busy until
// Jellyfin restarts; twice, and another viewer of the same channel is cut off.

const CHANNEL = { ...ITEM, Id: 'channel-1', Name: 'One', Type: 'TvChannel', RunTimeTicks: undefined } as JellyfinItem;

let h: Harness;
afterEach(() => { h?.cleanup(); vi.useRealTimers(); });

/** Play for a moment, then run dry. */
const runDry = async () => {
  vi.useFakeTimers();
  Object.defineProperty(h.element(), 'readyState', { configurable: true, value: 2 });
  h.element().currentTime = 25;
  await h.act(() => { for (const type of ['timeupdate', 'playing', 'waiting']) h.element().dispatchEvent(new Event(type)); });
};
const granted = () => h.requests.map((_, index) => `session-${index + 1}`);

describe('the tuner behind a channel', () => {
  it('is freed once by Stop', async () => {
    h = await mountPlayback({ live: true });
    await h.act(() => h.playback().playItem(CHANNEL));
    await h.act(() => h.playback().stop());
    expect(h.encodingStops).toEqual(['session-1']);
    expect(h.liveCloses).toEqual(['session-1']);
  });

  it('is freed by the encoder release when Stop comes before the play was announced', async () => {
    // Jellyfin ignores a stream named by a session it does not know yet.
    h = await mountPlayback({ live: true });
    h.element().play = () => new Promise<void>(() => {});
    let named: unknown = 'unset';
    const original = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/stream/session')) named = JSON.parse(String(init?.body)).liveStreamId;
      return original(input, init);
    }));
    await h.act(() => { void h.playback().playItem(CHANNEL); });
    await h.act(() => h.playback().stop());
    expect(h.reports.map((report) => report.event)).toEqual(['stopped']);
    expect(named).toBeUndefined();
    expect(h.liveCloses).toEqual(['session-1']);
  });

  it('is freed when the channel is closed while it is still opening', async () => {
    h = await mountPlayback({ live: true });
    h.holdStreamInfo();
    let starting!: Promise<void>;
    await h.act(() => { starting = h.playback().playItem(CHANNEL); });
    await h.act(() => h.playback().stop());
    await h.act(async () => { h.releaseStreamInfo(); await starting; });
    expect(h.liveCloses).toEqual(['session-1']);
  });

  it('is freed for every channel passed on the way to another', async () => {
    h = await mountPlayback({ live: true });
    h.holdStreamInfo();
    const starting: Promise<void>[] = [];
    await h.act(() => { starting.push(h.playback().playItem(CHANNEL)); });
    await h.act(() => { starting.push(h.playback().playItem({ ...CHANNEL, Id: 'channel-2' })); });
    await h.act(async () => { h.releaseStreamInfo(); await Promise.all(starting); });
    await h.act(() => h.playback().stop());
    expect(h.requests).toHaveLength(2);
    expect([...h.liveCloses].sort()).toEqual(granted());
  });

  it('is freed when a new quality opens the channel again', async () => {
    h = await mountPlayback({ live: true });
    await h.act(() => h.playback().playItem(CHANNEL));
    await h.act(async () => { await h.playback().setMaxBitrate(4_000_000); });
    expect(h.requests).toHaveLength(2);
    expect(h.liveCloses).toEqual(['session-1']);
    await h.act(() => h.playback().stop());
    expect(h.liveCloses).toEqual(granted());
  });
});

describe('a channel that sends nothing', () => {
  it('says so when its source ends, instead of closing the player', async () => {
    h = await mountPlayback({ live: true });
    await h.act(() => h.playback().playItem(CHANNEL));
    await h.act(() => { h.element().dispatchEvent(new Event('ended')); });
    expect(h.playback().status).toBe('error');
    expect(h.playback().error).toMatch(/stopped sending/);
    expect(h.liveCloses).toEqual(['session-1']);
  });

  it('is asked for once: a second try waits behind the first', async () => {
    h = await mountPlayback({ live: true });
    h.failStreamInfoFor('channel-1');
    await h.act(() => h.playback().playItem(CHANNEL));
    expect(h.requests).toHaveLength(1);
    expect(h.playback().status).toBe('error');
  });

  it('fails after a while when a broadcast stops, and frees the tuner', async () => {
    h = await mountPlayback({ live: true });
    await h.act(() => h.playback().playItem(CHANNEL));
    await runDry();
    await h.act(async () => { await vi.advanceTimersByTimeAsync(40_000); });
    expect(h.playback().status).not.toBe('error');
    await h.act(async () => { await vi.advanceTimersByTimeAsync(6_000); });
    expect(h.playback().status).toBe('error');
    expect(h.playback().error).toMatch(/stopped sending/);
    expect(h.liveCloses).toEqual(['session-1']);
  });

  it('is opened again by Retry only once the failed stream has been closed', async () => {
    h = await mountPlayback({ live: true });
    await h.act(() => h.playback().playItem(CHANNEL));
    h.holdStopRequests();
    await h.act(() => { h.element().dispatchEvent(new Event('ended')); });
    await h.act(() => { h.playback().retry(); });
    expect(h.requests).toHaveLength(1);
    await h.act(() => { h.releaseStopReport(); });
    await h.act(() => { h.releaseEncodingStop(); });
    expect(h.requests).toHaveLength(2);
    expect(h.playback().status).toBe('playing');
  });

  it('is not opened after all when Stop comes while Retry waits', async () => {
    h = await mountPlayback({ live: true });
    await h.act(() => h.playback().playItem(CHANNEL));
    h.holdStopRequests();
    await h.act(() => { h.element().dispatchEvent(new Event('ended')); });
    await h.act(() => { h.playback().retry(); });
    await h.act(() => { void h.playback().stop(); });
    await h.act(() => { h.releaseStopReport(); });
    await h.act(() => { h.releaseEncodingStop(); });
    expect(h.requests).toHaveLength(1);
  });

  it('leaves a film that buffers for a minute alone', async () => {
    h = await mountPlayback();
    await h.act(() => h.playback().playItem(ITEM));
    await runDry();
    await h.act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(h.playback().status).not.toBe('error');
  });
});
