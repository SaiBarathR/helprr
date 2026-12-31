import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openStream } from '@/lib/jellyfin-playback/open-stream';
import type { PlaybackInfoRequest, PlaybackInfoResponse } from '@/types/jellyfin-streaming';

const request = { itemId: 'channel', deviceId: 'device', deviceName: 'Phone' } as PlaybackInfoRequest;
const opened = { PlaySessionId: 'play', MediaSources: [{ Id: 'source', LiveStreamId: 'tuner' }] } as unknown as PlaybackInfoResponse;
const closeLiveStream = vi.fn(async () => undefined);

beforeEach(() => { vi.useFakeTimers(); closeLiveStream.mockClear(); });
afterEach(() => { vi.useRealTimers(); });

describe('openStream', () => {
  it('leaves an answered channel open for the player', async () => {
    const { playback } = await openStream({ getPlaybackInfo: async () => opened, closeLiveStream }, request);
    expect(playback).toBe(opened);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(closeLiveStream).not.toHaveBeenCalled();
  });

  it('closes a channel that opens after the viewer was told it failed', async () => {
    const getPlaybackInfo = () => new Promise<PlaybackInfoResponse>((resolve) => { setTimeout(() => resolve(opened), 90_000); });
    const outcome = openStream({ getPlaybackInfo, closeLiveStream }, request).catch((error: Error) => error.message);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await outcome).toMatch(/did not answer/);
    expect(closeLiveStream).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(closeLiveStream).toHaveBeenCalledExactlyOnceWith('tuner', 'device', 'Phone');
  });

  it('passes on what Jellyfin refused, with nothing to close', async () => {
    const getPlaybackInfo = async () => { throw new Error('refused'); };
    await expect(openStream({ getPlaybackInfo, closeLiveStream }, request)).rejects.toThrow('refused');
    expect(closeLiveStream).not.toHaveBeenCalled();
  });
});
