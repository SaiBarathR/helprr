import type { User } from '@prisma/client';
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  findVideos: vi.fn(),
  updateStates: vi.fn(),
  createStates: vi.fn(),
  transaction: vi.fn(),
  can: vi.fn(),
  context: vi.fn(),
  played: vi.fn(),
  hidden: vi.fn(),
  seen: vi.fn(),
  updateFiles: vi.fn(),
  decide: vi.fn(),
  youtubeSettings: vi.fn(),
  client: { queryItems: vi.fn(), markPlayed: vi.fn(), markUnplayed: vi.fn() },
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    creatorVideo: { findMany: mocks.findVideos },
    archiveMediaFile: { updateMany: mocks.updateFiles },
    creatorVideoState: { updateMany: mocks.updateStates, createMany: mocks.createStates },
    $transaction: mocks.transaction,
  },
}));
vi.mock('@/lib/permissions', () => ({ can: mocks.can }));
vi.mock('@/lib/service-helpers', () => ({
  getJellyfinUserContext: mocks.context,
  isJellyfinUnavailable: (error: Error) => error.message === 'unlinked',
}));
vi.mock('@/lib/cache/jellyfin-catalog', () => ({ invalidateJellyfinCatalog: vi.fn() }));
vi.mock('@/lib/cache/jellyfin-watch-status-cache', () => ({ invalidateWatchStatus: vi.fn(), watchStatusMapSeed: vi.fn() }));
vi.mock('@/lib/logger', () => ({ logger: { warn: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/youtube/policy', () => ({ decideForYoutubeVideo: mocks.decide, POLICY_VIDEO: { id: true } }));
vi.mock('@/lib/youtube/settings', () => ({ getYoutubeSettings: mocks.youtubeSettings }));
vi.mock('./feed', () => ({ loadSeenVideos: mocks.seen }));
vi.mock('./policy-store', () => ({ decideForVideo: mocks.decide }));
vi.mock('./library-access', () => ({ libraryHiddenFrom: mocks.hidden }));
vi.mock('./retention', () => ({ loadPlayedDates: mocks.played }));

import { markVideosResponse, videoStatesResponse } from './video-state';

const user = { id: 'u', jellyfinUserId: 'viewer' } as User;
const NOW = new Date('2026-12-31T12:00:00.000Z');

/** Videos named in the request, each with one Jellyfin item called `item-<id>` unless listed as `outside`. */
const inLibrary = (ids: string[], outside: string[] = []) => mocks.findVideos.mockResolvedValue([
  ...ids.map((id) => ({ id, mediaFiles: [{ jellyfinItemId: `item-${id}`, keepForever: false }] })),
  ...outside.map((id) => ({ id, mediaFiles: [] })),
]);
const inJellyfin = (items: Record<string, { Played: boolean; LastPlayedDate?: string; PlaybackPositionTicks?: number }>) => (
  mocks.client.queryItems.mockResolvedValue({ Items: Object.entries(items).map(([Id, UserData]) => ({ Id, UserData })) })
);

async function mark(body: unknown, platform: 'TWITCH' | 'YOUTUBE' = 'TWITCH') {
  const response = await markVideosResponse(new NextRequest('http://test/x', { method: 'POST', body: JSON.stringify(body) }), user, platform);
  return { status: response.status, results: (await response.json()).results };
}
const read = async (query: string, platform: 'TWITCH' | 'YOUTUBE' = 'TWITCH') => (
  (await videoStatesResponse(new NextRequest(`http://test/x?${query}`), user, platform)).json()
);

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  mocks.can.mockReturnValue(true);
  mocks.context.mockResolvedValue({ client: mocks.client, connectionFingerprint: 'f', jellyfinUserId: 'viewer' });
  mocks.played.mockResolvedValue(new Map());
  mocks.hidden.mockResolvedValue(false);
  mocks.seen.mockResolvedValue(new Set());
  mocks.decide.mockResolvedValue({ policy: { deleteAfterWatchedDays: 2 } });
});

describe('marking watched', () => {
  it('sets Jellyfin first, dated now, then Helprr', async () => {
    inLibrary(['a']);
    inJellyfin({ 'item-a': { Played: false } });
    expect(await mark({ value: true, watched: ['a'] })).toEqual({ status: 200, results: [{ id: 'a', watched: true, seen: true }] });
    expect(mocks.client.markPlayed).toHaveBeenCalledWith('item-a', NOW);
    expect(mocks.client.markPlayed.mock.invocationCallOrder[0]).toBeLessThan(mocks.transaction.mock.invocationCallOrder[0]);
    expect(mocks.createStates.mock.calls[0][0].data).toEqual([{ userId: 'u', videoId: 'a', seenAt: NOW }]);
  });

  it('dates an unfinished play from weeks ago now, so cleanup cannot take it at once', async () => {
    inLibrary(['a']);
    inJellyfin({ 'item-a': { Played: false, LastPlayedDate: '2026-12-01T00:00:00.000Z', PlaybackPositionTicks: 5 } });
    await mark({ value: true, watched: ['a'] });
    expect(mocks.client.markPlayed).toHaveBeenCalledWith('item-a', NOW);
  });

  it('keeps the date of a video already watched', async () => {
    inLibrary(['a']);
    inJellyfin({ 'item-a': { Played: true, LastPlayedDate: '2026-12-20T00:00:00.000Z' } });
    expect((await mark({ value: true, watched: ['a'] })).results).toEqual([{ id: 'a', watched: true, seen: true }]);
    expect(mocks.client.markPlayed).not.toHaveBeenCalled();
  });

  it('leaves the resume position of a video that was never finished when unmarking', async () => {
    inLibrary(['a', 'b']);
    inJellyfin({ 'item-a': { Played: false, PlaybackPositionTicks: 5 }, 'item-b': { Played: true } });
    await mark({ value: false, watched: ['a', 'b'] });
    expect(mocks.client.markUnplayed.mock.calls).toEqual([['item-b']]);
  });

  it('drops the date YouTube cleanup showed, only when it came from this viewer', async () => {
    inLibrary(['a']);
    inJellyfin({ 'item-a': { Played: true } });
    mocks.youtubeSettings.mockResolvedValue({ autoCleanupEnabled: true, cleanupJellyfinUserId: 'someone' });
    await mark({ value: false, watched: ['a'] }, 'YOUTUBE');
    expect(mocks.updateFiles).not.toHaveBeenCalled();

    mocks.youtubeSettings.mockResolvedValue({ autoCleanupEnabled: false, cleanupJellyfinUserId: 'viewer' });
    await mark({ value: false, watched: ['a'] }, 'YOUTUBE');
    expect(mocks.updateFiles).toHaveBeenCalledWith({ where: { platform: 'YOUTUBE', videoId: { in: ['a'] } }, data: { clearsAt: null } });
  });

  it('leaves Helprr alone for a video Jellyfin refused, and still does the rest', async () => {
    inLibrary(['a', 'b']);
    inJellyfin({ 'item-a': { Played: false }, 'item-b': { Played: false } });
    mocks.client.markPlayed.mockImplementation(async (id: string) => { if (id === 'item-a') throw new Error('500'); });
    expect((await mark({ value: true, watched: ['a', 'b'] })).results).toEqual([
      { id: 'a', watched: false, seen: false },
      { id: 'b', watched: true, seen: true },
    ]);
    expect(mocks.createStates.mock.calls[0][0].data.map((row: { videoId: string }) => row.videoId)).toEqual(['b']);
  });

  it('never says watched for a video that is gone from Jellyfin, or was never there', async () => {
    inLibrary(['hidden'], ['outside']);
    inJellyfin({});
    expect((await mark({ value: true, watched: ['hidden', 'outside'] })).results).toEqual([
      { id: 'hidden', watched: false, seen: false },
      { id: 'outside', watched: false, seen: false },
    ]);
    expect(mocks.client.markPlayed).not.toHaveBeenCalled();
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it('says so when Jellyfin took it and Helprr did not', async () => {
    inLibrary(['a']);
    inJellyfin({ 'item-a': { Played: false } });
    mocks.transaction.mockRejectedValue(new Error('database'));
    expect((await mark({ value: true, watched: ['a'] })).results).toEqual([{ id: 'a', watched: true, seen: false }]);
  });

  it('still marks what is only seen when Jellyfin does not answer', async () => {
    inLibrary(['a'], ['b']);
    mocks.client.queryItems.mockRejectedValue(new Error('ECONNREFUSED'));
    expect((await mark({ value: true, watched: ['a'], seen: ['b'] })).results).toEqual([
      { id: 'a', watched: false, seen: false },
      { id: 'b', seen: true },
    ]);
  });

  it('writes to Jellyfin five at a time', async () => {
    const ids = Array.from({ length: 12 }, (_, index) => `v${index}`);
    inLibrary(ids);
    inJellyfin(Object.fromEntries(ids.map((id) => [`item-${id}`, { Played: false }])));
    let running = 0;
    let most = 0;
    mocks.client.markPlayed.mockImplementation(async () => {
      most = Math.max(most, ++running);
      await new Promise((resolve) => setTimeout(resolve, 1));
      running--;
    });
    await mark({ value: true, watched: ids });
    expect(mocks.client.markPlayed).toHaveBeenCalledTimes(12);
    expect(most).toBe(5);
  });

  it('needs the permission to change what is watched, and a linked account', async () => {
    mocks.can.mockReturnValue(false);
    expect((await mark({ value: true, watched: ['a'] })).status).toBe(403);
    expect(mocks.findVideos).not.toHaveBeenCalled();

    mocks.can.mockReturnValue(true);
    inLibrary(['a']);
    mocks.context.mockRejectedValue(new Error('unlinked'));
    expect((await mark({ value: true, watched: ['a'] })).status).toBe(409);
    expect(mocks.transaction).not.toHaveBeenCalled();
  });
});

describe('marking seen', () => {
  it('never touches Jellyfin, even for a video that is there', async () => {
    mocks.can.mockReturnValue(false);
    inLibrary(['a']);
    expect(await mark({ value: true, seen: ['a'] })).toEqual({ status: 200, results: [{ id: 'a', seen: true }] });
    expect(mocks.context).not.toHaveBeenCalled();
  });

  it('clears it again', async () => {
    inLibrary([], ['a']);
    await mark({ value: false, seen: ['a'] });
    expect(mocks.updateStates).toHaveBeenCalledWith({ where: { userId: 'u', videoId: { in: ['a'] } }, data: { seenAt: null } });
    // Its own row, or a saved file would make it seen again.
    expect(mocks.createStates).toHaveBeenCalledWith({ data: [{ userId: 'u', videoId: 'a', seenAt: null }], skipDuplicates: true });
  });

  it('looks for the videos on this platform only, and reports one it cannot find', async () => {
    mocks.findVideos.mockResolvedValue([]);
    expect((await mark({ value: true, seen: ['twitch-video'] }, 'YOUTUBE')).results).toEqual([{ id: 'twitch-video', seen: false }]);
    expect(mocks.findVideos.mock.calls[0][0].where).toEqual({ id: { in: ['twitch-video'] }, platform: 'YOUTUBE' });
  });
});

it.each([
  ['no value', { seen: ['a'] }],
  ['nothing to mark', { value: true }],
  ['ids that are not text', { value: true, seen: [1] }],
  ['more than a hundred', { value: true, seen: Array.from({ length: 101 }, (_, index) => `v${index}`) }],
])('refuses %s', async (_name, body) => {
  expect((await mark(body)).status).toBe(400);
  expect(mocks.findVideos).not.toHaveBeenCalled();
});

describe('reading states', () => {
  it('keeps seen and watched apart', async () => {
    mocks.findVideos.mockResolvedValue([
      { id: 'a', mediaFiles: [{ jellyfinItemId: 'item-a', keepForever: false }] },
      { id: 'b', mediaFiles: [] },
    ]);
    mocks.played.mockResolvedValue(new Map([['item-a', NOW]]));
    mocks.seen.mockResolvedValue(new Set(['b']));
    expect(await read('ids=a,b')).toEqual({ states: { a: { seen: false, watched: true }, b: { seen: true, watched: false } } });
    expect(mocks.decide).not.toHaveBeenCalled();
  });

  it('says when cleanup could delete a video once it is watched, but not one kept forever', async () => {
    mocks.findVideos.mockResolvedValue([
      { id: 'a', mediaFiles: [{ jellyfinItemId: 'item-a', keepForever: false }] },
      { id: 'b', mediaFiles: [{ jellyfinItemId: 'item-b', keepForever: true }] },
    ]);
    expect(await read('cleanup=1&ids=a,b')).toEqual({
      states: { a: { seen: false, watched: false, clearsAfterDays: 2 }, b: { seen: false, watched: false } },
    });
  });

  it('says which videos this user cannot open in Jellyfin', async () => {
    inLibrary(['a'], ['b']);
    mocks.hidden.mockResolvedValue(true);
    expect(await read('ids=a,b')).toEqual({ states: { a: { seen: false, watched: false, hiddenInJellyfin: true }, b: { seen: false, watched: false } } });
  });

  it('works a rule out once for each channel and type, not for every video', async () => {
    mocks.findVideos.mockResolvedValue([['a', 'one'], ['b', 'one'], ['c', 'two']].map(([id, creatorId]) => (
      { id, creatorId, type: 'UPLOAD', mediaFiles: [{ jellyfinItemId: `item-${id}`, keepForever: false }] }
    )));
    const { states } = await read('cleanup=1&ids=a,b,c');
    expect(Object.values(states)).toHaveLength(3);
    expect(mocks.decide).toHaveBeenCalledTimes(2);
  });

  it('counts a rule of no days at all', async () => {
    inLibrary(['a']);
    mocks.decide.mockResolvedValue({ policy: { deleteAfterWatchedDays: 0 } });
    expect((await read('cleanup=1&ids=a')).states.a.clearsAfterDays).toBe(0);
  });

  it.each([
    ['the viewer YouTube cleanup goes by', true, 'VIEW-ER', 2],
    ['anyone else', true, 'someone', undefined],
    ['that viewer while cleanup is off', false, 'viewer', undefined],
  ])('warns %s', async (_name, autoCleanupEnabled, cleanupJellyfinUserId, days) => {
    inLibrary(['a']);
    mocks.youtubeSettings.mockResolvedValue({ autoCleanupEnabled, cleanupJellyfinUserId });
    expect((await read('cleanup=1&ids=a', 'YOUTUBE')).states.a.clearsAfterDays).toBe(days);
  });

  it('does not warn someone who cannot run the Twitch cleanup', async () => {
    inLibrary(['a']);
    mocks.can.mockReturnValue(false);
    expect((await read('cleanup=1&ids=a')).states.a).not.toHaveProperty('clearsAfterDays');
  });

  it('refuses no videos, and more than a hundred', async () => {
    const ids = Array.from({ length: 101 }, (_, index) => `v${index}`).join(',');
    expect(await read('ids=')).toHaveProperty('error');
    expect(await read(`ids=${ids}`)).toHaveProperty('error');
  });
});
