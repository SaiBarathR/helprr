import { PrismaClient, type ArchivePlatform, type CreatorVideoType, type User } from '@prisma/client';
import { NextRequest } from 'next/server';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const url = process.env.TWITCH_QUEUE_TEST_DATABASE_URL;
const prisma = url ? new PrismaClient({ datasources: { db: { url } } }) : null;
const auth = vi.hoisted(() => ({ userId: 'new-videos-me' }));
const jellyfin = vi.hoisted(() => ({ queryItems: vi.fn(), warn: vi.fn() }));
vi.mock('@/lib/db', () => ({ get prisma() { return prisma; } }));
vi.mock('@/lib/logger', () => ({ logger: { warn: jellyfin.warn, debug: vi.fn(), info: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/auth', () => ({ requireUserCapability: async () => ({ ok: true, user: { id: auth.userId } }) }));
vi.mock('@/lib/api-logger', () => ({ withApiLogging: <T,>(handler: T) => handler }));
vi.mock('@/lib/service-helpers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/service-helpers')>()),
  getJellyfinClientForUser: async (user: { jellyfinUserId: string }) => ({
    queryItems: (params: unknown) => jellyfin.queryItems(user.jellyfinUserId, params),
  }),
}));

import { GET as readFeed } from '@/app/api/youtube/feed/route';
import { POST as setVideoState } from '@/app/api/youtube/videos/[id]/state/route';
import { buildFeedWhere, countNewVideos, NEW_MAX_AGE_DAYS } from './feed';
import { feedGroups } from './feed-groups';
import { markVideosWatchedInJellyfin, resetWatchedCheckForTests } from './jellyfin-watched';
import { markAllSeen, markAllSeenResponse } from './mark-all-seen';
import { markVideosResponse, videoStatesResponse } from './video-state';

const DAY = 86_400_000;
const ME = 'new-videos-me';
const OTHER = 'new-videos-other';

// Needs a migrated, disposable PostgreSQL; skipped without one.
describe.skipIf(!url || !url.endsWith('/helprr_migration_test'))('which videos count as new, against PostgreSQL', () => {
  const db = prisma!;
  const ago = (days: number) => new Date(Date.now() - days * DAY);
  let next = 0;

  async function creator(options: { platform?: ArchivePlatform; bell?: boolean; follow?: string[] } = {}) {
    const { platform = 'YOUTUBE', bell = true, follow = [ME, OTHER] } = options;
    const name = `nv-${++next}`;
    const { id } = await db.creator.create({ data: { platform, externalId: name, login: name, folderName: name, displayName: name, baselinedAt: ago(200) } });
    for (const userId of follow) {
      await db.creatorSubscription.create({ data: { userId, creatorId: id, createdAt: ago(200), notifyNewVods: userId === ME ? bell : true } });
    }
    return id;
  }
  async function video(creatorId: string, options: { daysAgo?: number; type?: CreatorVideoType; sourceCreatedAt?: Date } = {}) {
    const { platform } = await db.creator.findUniqueOrThrow({ where: { id: creatorId } });
    const at = options.sourceCreatedAt ?? ago(options.daysAgo ?? 1);
    const name = `nv-video-${++next}`;
    return (await db.creatorVideo.create({
      data: { platform, externalId: name, creatorId, type: options.type ?? 'UPLOAD', title: name, sourceCreatedAt: at, durationSeconds: 600, notifiedAt: ago(1) },
    })).id;
  }
  async function playlist(videoIds: string[], bell = true) {
    const name = `nv-list-${++next}`;
    const { id } = await db.creatorPlaylist.create({ data: { externalId: name, title: name, baselinedAt: ago(200) } });
    await db.creatorPlaylistSubscription.create({ data: { userId: ME, playlistId: id, createdAt: ago(200), notifyNewVideos: bell } });
    await db.creatorPlaylistVideo.createMany({ data: videoIds.map((videoId) => ({ playlistId: id, videoId, createdAt: ago(1) })) });
    return id;
  }
  const save = async (videoId: string, jellyfinItemId: string | null = null) => {
    const { platform } = await db.creatorVideo.findUniqueOrThrow({ where: { id: videoId } });
    return db.archiveMediaFile.create({ data: { platform, videoId, relativePath: `nv/${videoId}.mkv`, sizeBytes: 1, durationSeconds: 1, videoCodec: 'h264', jellyfinItemId } });
  };
  const deleted = (videoId: string, kind: 'FILE' | 'ORIGINAL' = 'FILE', cause: 'PERSON' | 'RULE' | 'OUTSIDE' = 'PERSON') => (
    db.archiveDeletedFile.create({ data: { platform: 'YOUTUBE', videoId, title: 'x', streamer: 'x', kind, cause, freedBytes: 1 } })
  );
  const setSettings = (data: { showNewVideoCounts?: boolean; downloadedCountsAsSeen?: boolean }, userId = ME) => (
    db.userSettings.upsert({ where: { userId }, update: data, create: { userId, ...data } })
  );
  const setState = (videoId: string, seenAt: Date | null, userId = ME) => (
    db.creatorVideoState.upsert({ where: { userId_videoId: { userId, videoId } }, update: { seenAt }, create: { userId, videoId, seenAt } })
  );
  const newIds = async (userId = ME, platform: ArchivePlatform = 'YOUTUBE', extra: Record<string, string> = {}) => (
    (await db.creatorVideo.findMany({ where: await buildFeedWhere(platform, userId, new URLSearchParams({ segment: 'new', ...extra })), select: { id: true } })).map(({ id }) => id).sort()
  );

  /** The badge, the New filter and the sum of every "N new" have to agree, whatever the case. */
  async function expectNew(ids: string[], userId = ME, platform: ArchivePlatform = 'YOUTUBE') {
    expect(await newIds(userId, platform)).toEqual([...ids].sort());
    expect(await countNewVideos(platform, userId)).toBe(ids.length);
    const groups = await feedGroups(platform, userId, new URLSearchParams({ segment: 'all' }), (row) => row);
    expect(groups.groups.reduce((sum, group) => sum + group.newCount, 0)).toBe(ids.length);
  }

  async function clear() {
    await db.archiveJob.deleteMany();
    await db.archiveDeletedFile.deleteMany();
    await db.creatorPlaylist.deleteMany();
    await db.creator.deleteMany();
    await db.user.deleteMany({ where: { id: { in: [ME, OTHER] } } });
  }
  beforeEach(async () => {
    await clear();
    for (const id of [ME, OTHER]) await db.user.create({ data: { id, username: id, displayName: id, jellyfinUserId: `jf-${id}`, permissions: { 'twitch.view': true, 'youtube.view': true } } });
    resetWatchedCheckForTests();
    jellyfin.queryItems.mockReset().mockResolvedValue({ Items: [] });
    jellyfin.warn.mockClear();
  });
  afterAll(async () => {
    await clear();
    await db.$disconnect();
  });

  it('leaves out a channel with its bell off, keeps it in the feed, and counts it again when the bell is back on', async () => {
    const loud = await video(await creator());
    const quietChannel = await creator({ bell: false });
    const quiet = await video(quietChannel);
    await expectNew([loud]);
    const all = await db.creatorVideo.count({ where: await buildFeedWhere('YOUTUBE', ME, new URLSearchParams({ segment: 'all' })) });
    expect(all).toBe(2);
    await db.creatorSubscription.updateMany({ where: { userId: ME, creatorId: quietChannel }, data: { notifyNewVods: true } });
    await expectNew([loud, quiet]);
  });

  it('counts a video of a muted channel that a followed list with its bell on brings in, once', async () => {
    const shared = await video(await creator({ bell: false }));
    const list = await playlist([shared]);
    await playlist([shared]);
    await expectNew([shared]);
    await db.creatorPlaylistSubscription.updateMany({ where: { userId: ME }, data: { notifyNewVideos: false } });
    await expectNew([]);
    await db.creatorPlaylistSubscription.updateMany({ where: { userId: ME, playlistId: list }, data: { notifyNewVideos: true } });
    await expectNew([shared]);
  });

  it('finds nothing new, and marks nothing, for someone who follows nothing or has every bell off', async () => {
    const id = await video(await creator({ follow: [OTHER] }));
    await expectNew([]);
    expect(await markAllSeen('YOUTUBE', ME)).toBe(0);
    await db.creatorSubscription.updateMany({ where: { userId: OTHER }, data: { notifyNewVods: false } });
    await expectNew([], OTHER);
    expect(await markAllSeen('YOUTUBE', OTHER)).toBe(1);
    expect(await db.creatorVideoState.findMany({ select: { userId: true, videoId: true } })).toEqual([{ userId: OTHER, videoId: id }]);
  });

  it('counts a video for exactly 90 days', async () => {
    const channel = await creator();
    const now = new Date();
    const edge = await video(channel, { sourceCreatedAt: new Date(now.getTime() - NEW_MAX_AGE_DAYS * DAY) });
    await video(channel, { sourceCreatedAt: new Date(now.getTime() - NEW_MAX_AGE_DAYS * DAY - 1) });
    const where = await buildFeedWhere('YOUTUBE', ME, new URLSearchParams({ segment: 'new' }), now);
    expect((await db.creatorVideo.findMany({ where })).map(({ id }) => id)).toEqual([edge]);
  });

  it('counts a downloaded video as seen or not by the setting, whoever or whatever saved it', async () => {
    const channel = await creator();
    const [byHand, byRule, unsaved] = [await video(channel), await video(channel), await video(channel)];
    for (const [videoId, source] of [[byHand, 'MANUAL'], [byRule, 'RULE']] as const) {
      await save(videoId);
      await db.archiveJob.create({ data: { platform: 'YOUTUBE', kind: 'DOWNLOAD', videoId, state: 'DONE', source } });
    }
    await expectNew([unsaved]);
    await setSettings({ downloadedCountsAsSeen: false });
    await expectNew([byHand, byRule, unsaved]);
    await expectNew([unsaved], OTHER);
    await setSettings({ downloadedCountsAsSeen: true });
    await expectNew([unsaved]);
  });

  it('counts a video whose file was deleted as seen, whatever the setting, but not a removed original', async () => {
    const channel = await creator();
    const [person, rule, outside, original] = [await video(channel), await video(channel), await video(channel), await video(channel)];
    await deleted(person);
    await deleted(rule, 'FILE', 'RULE');
    await deleted(outside, 'FILE', 'OUTSIDE');
    await deleted(original, 'ORIGINAL', 'RULE');
    await expectNew([original]);
    await setSettings({ downloadedCountsAsSeen: false });
    await expectNew([original]);
  });

  it('keeps a video marked unseen, though it is downloaded and its older file was deleted', async () => {
    const id = await video(await creator());
    await save(id);
    await deleted(id);
    await setState(id, null);
    await expectNew([id]);
    await expectNew([], OTHER);
    await setState(id, new Date());
    await expectNew([]);
  });

  it('hides only the badge when the counts are off', async () => {
    const id = await video(await creator());
    await setSettings({ showNewVideoCounts: false });
    expect(await countNewVideos('YOUTUBE', ME)).toBe(0);
    expect(await newIds()).toEqual([id]);
    expect(await countNewVideos('YOUTUBE', OTHER)).toBe(1);
  });

  it('keeps a list still while it is read, and only the list', async () => {
    const channel = await creator();
    const [first, second, third] = [await video(channel), await video(channel), await video(channel)];
    await setState(first, ago(1));
    const asOf = new Date();
    await setState(second, new Date(asOf.getTime() + 1000));
    await save(third);
    expect(await newIds(ME, 'YOUTUBE', { asOf: asOf.toISOString() })).toEqual([second, third].sort());
    expect(await newIds(ME, 'YOUTUBE', { asOf: asOf.toISOString(), without: third })).toEqual([second]);
    await expectNew([]);
    // Saved before and deleted after: it was seen already, so it does not turn up now.
    const fourth = await video(channel);
    await deleted(fourth);
    expect(await newIds(ME, 'YOUTUBE', { asOf: asOf.toISOString() })).toEqual([second, third].sort());
    await setSettings({ downloadedCountsAsSeen: false });
    expect(await newIds(ME, 'YOUTUBE', { asOf: asOf.toISOString() })).toEqual([second, third, fourth].sort());
    // Marked by hand leaves the list, not the count.
    await setState(third, null);
    const held = await feedGroups('YOUTUBE', ME, new URLSearchParams({ segment: 'all', asOf: asOf.toISOString(), without: third }), (row) => row);
    expect(held.groups[0].newCount).toBe(1);
    await setSettings({ downloadedCountsAsSeen: true });
    await setState(third, new Date());
    // Nothing but a moment that has passed is taken.
    for (const value of ['nonsense', new Date(Date.now() + DAY).toISOString()]) expect(await newIds(ME, 'YOUTUBE', { asOf: value })).toEqual([]);
  });

  it('tells each row whether it is seen, new, and worth recording when scrolled past', async () => {
    const channel = await creator();
    const [fresh, saved, opened, unseen] = [await video(channel), await video(channel), await video(channel), await video(channel)];
    const [quiet, old] = [await video(await creator({ bell: false })), await video(channel, { daysAgo: 120 })];
    await save(saved);
    await save(unseen);
    await setState(opened, new Date());
    await setState(unseen, null);
    const { videos } = await (await readFeed(new NextRequest('http://localhost/feed?segment=all'))).json() as { videos: Array<Record<string, unknown>> };
    const flags = Object.fromEntries(videos.map(({ id, seen, isNew, unread }) => [id as string, { seen, isNew, unread }]));
    expect(flags).toEqual({
      [fresh]: { seen: false, isNew: true, unread: true },
      [saved]: { seen: true, isNew: false, unread: true },
      [opened]: { seen: true, isNew: false, unread: false },
      [unseen]: { seen: false, isNew: true, unread: false },
      [quiet]: { seen: false, isNew: false, unread: true },
      [old]: { seen: false, isNew: false, unread: false },
    });
  });

  it('does not take hiding and showing a video again for a mark as unseen', async () => {
    const channel = await creator();
    const [saved, opened] = [await video(channel), await video(channel)];
    await save(saved);
    await setState(opened, new Date());
    const set = (id: string, body: object) => (
      setVideoState(new NextRequest('http://localhost/state', { method: 'POST', body: JSON.stringify(body) }), { params: Promise.resolve({ id }) })
    );
    for (const id of [saved, opened]) {
      await set(id, { hidden: true });
      expect((await set(id, { hidden: false })).status).toBe(200);
    }
    await expectNew([]);
    await set(saved, { seen: false });
    await expectNew([saved]);
  });

  it('marks by hand and by scrolling, and only a hand undoes "Mark unseen"', async () => {
    const channel = await creator();
    const [saved, fresh] = [await video(channel), await video(channel)];
    await save(saved);
    const user = await db.user.findUniqueOrThrow({ where: { id: ME } }) as User;
    const mark = (body: object) => markVideosResponse(new NextRequest('http://localhost/state', { method: 'POST', body: JSON.stringify(body) }), user, 'YOUTUBE');
    const seen = async () => {
      const { states } = await (await videoStatesResponse(new NextRequest(`http://localhost/state?ids=${saved},${fresh}`), user, 'YOUTUBE')).json();
      return [states[saved].seen, states[fresh].seen];
    };
    expect(await seen()).toEqual([true, false]);
    await mark({ value: false, seen: [saved] });
    await expectNew([saved, fresh]);
    await mark({ value: true, seen: [saved, fresh], scrolled: true });
    await expectNew([saved]);
    expect(await seen()).toEqual([false, true]);
    await mark({ value: true, seen: [saved] });
    await expectNew([]);
    await expectNew([fresh], OTHER);
  });

  describe('mark all as seen', () => {
    it('covers one channel, with its Shorts and downloaded videos, and nobody else', async () => {
      const [channel, elsewhere] = [await creator(), await creator()];
      const [upload, short, saved] = [await video(channel), await video(channel, { type: 'SHORT' }), await video(channel)];
      await save(saved);
      const other = await video(elsewhere);
      expect(await markAllSeen('YOUTUBE', ME, channel)).toBe(3);
      await expectNew([other]);
      expect(await newIds(ME, 'YOUTUBE', { type: 'SHORT' })).toEqual([]);
      // Marked, so the setting cannot bring it back.
      await setSettings({ downloadedCountsAsSeen: false });
      await expectNew([other]);
      await setSettings({ downloadedCountsAsSeen: false }, OTHER);
      await expectNew([upload, saved, other], OTHER);
      expect(await newIds(OTHER, 'YOUTUBE', { type: 'SHORT' })).toEqual([short]);
    });

    it('covers every channel of one platform, muted ones and unseen marks included, in any number', async () => {
      const [loud, muted, twitch] = [await creator(), await creator({ bell: false }), await creator({ platform: 'TWITCH' })];
      const stream = await video(twitch, { type: 'ARCHIVE' });
      await db.creatorVideo.createMany({
        data: Array.from({ length: 1100 }, (_, index) => ({
          platform: 'YOUTUBE' as const, externalId: `nv-many-${index}`, creatorId: loud, type: 'UPLOAD' as const, title: 'x', sourceCreatedAt: ago(2), durationSeconds: 1, notifiedAt: ago(1),
        })),
      });
      await video(muted);
      const unseen = await video(loud);
      await setState(unseen, null);
      expect(await markAllSeen('YOUTUBE', ME)).toBe(1102);
      await expectNew([]);
      await db.creatorSubscription.updateMany({ where: { userId: ME, creatorId: muted }, data: { notifyNewVods: true } });
      await expectNew([]);
      await expectNew([stream], ME, 'TWITCH');
      expect(await db.creatorVideoState.count({ where: { userId: OTHER } })).toBe(0);
    });

    it('refuses a creator it cannot read, instead of marking everything', async () => {
      const id = await video(await creator());
      const post = (body?: string) => markAllSeenResponse(new NextRequest('http://localhost/seen', { method: 'POST', body }), ME, 'YOUTUBE');
      for (const creatorId of [null, '', 7, ['a']]) expect((await post(JSON.stringify({ creatorId }))).status).toBe(400);
      expect(await (await post(JSON.stringify({ creatorId: 'nobody' }))).json()).toEqual({ marked: 0 });
      await expectNew([id]);
      expect(await (await post()).json()).toEqual({ marked: 1 });
    });
  });

  describe('watched in Jellyfin', () => {
    const played = (...items: Array<[string, Date?]>) => ({
      Items: items.map(([Id, date]) => ({ Id, UserData: { Played: true, LastPlayedDate: date?.toISOString() } })),
    });

    it('marks what each person watched, with one request each, and only for them', async () => {
      const [youtube, twitch] = [await creator(), await creator({ platform: 'TWITCH' })];
      const [watched, waiting, stream] = [await video(youtube), await video(youtube), await video(twitch, { type: 'ARCHIVE' })];
      await save(watched, 'item-1');
      await save(waiting, 'item-2');
      await save(stream, 'item-3');
      for (const userId of [ME, OTHER]) await setSettings({ downloadedCountsAsSeen: false }, userId);
      jellyfin.queryItems.mockImplementation(async (jellyfinUserId: string) => (jellyfinUserId === `jf-${ME}` ? played(['item-1', new Date()], ['item-3']) : { Items: [{ Id: 'item-1', UserData: { Played: false } }] }));
      await markVideosWatchedInJellyfin();
      expect(jellyfin.queryItems).toHaveBeenCalledTimes(2);
      expect(jellyfin.queryItems.mock.calls[0][1].Ids.split(',').sort()).toEqual(['item-1', 'item-2', 'item-3']);
      await expectNew([waiting]);
      await expectNew([], ME, 'TWITCH');
      await expectNew([watched, waiting], OTHER);
      await expectNew([stream], OTHER, 'TWITCH');
    });

    it('waits a few minutes between checks, and asks nothing about what is already seen', async () => {
      const id = await video(await creator());
      await save(id, 'item-1');
      const now = new Date();
      jellyfin.queryItems.mockResolvedValue(played(['item-1', now]));
      await markVideosWatchedInJellyfin(now);
      expect(jellyfin.queryItems).toHaveBeenCalledTimes(2);
      await markVideosWatchedInJellyfin(new Date(now.getTime() + 60_000));
      await markVideosWatchedInJellyfin(new Date(now.getTime() + 10 * 60_000));
      expect(jellyfin.queryItems).toHaveBeenCalledTimes(2);
    });

    it('changes nothing when Jellyfin cannot be reached, and does not wait for it once per person', async () => {
      const id = await video(await creator());
      await save(id, 'item-1');
      jellyfin.queryItems.mockRejectedValue(new Error('connect ECONNREFUSED'));
      await markVideosWatchedInJellyfin();
      expect(jellyfin.queryItems).toHaveBeenCalledOnce();
      expect(await db.creatorVideoState.count()).toBe(0);
    });

    it('goes on to the next person when Jellyfin refuses one', async () => {
      await save(await video(await creator()), 'item-1');
      jellyfin.queryItems.mockRejectedValue(Object.assign(new Error('404'), { response: { status: 404 } }));
      await markVideosWatchedInJellyfin();
      expect(jellyfin.queryItems).toHaveBeenCalledTimes(2);
    });

    it('leaves a video marked unseen after watching it, until it is watched again', async () => {
      const id = await video(await creator({ follow: [ME] }));
      await save(id, 'item-1');
      await setState(id, null);
      const now = Date.now();
      jellyfin.queryItems.mockResolvedValue(played(['item-1', ago(1)]));
      await markVideosWatchedInJellyfin(new Date(now));
      await expectNew([id]);
      jellyfin.queryItems.mockResolvedValue(played(['item-1', new Date(now + 60_000)]));
      await markVideosWatchedInJellyfin(new Date(now + 5 * 60_000));
      await expectNew([]);
    });
  });
});
