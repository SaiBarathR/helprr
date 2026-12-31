import type { ArchivePlatform, User } from '@prisma/client';
import { NextRequest, NextResponse } from 'next/server';
import { invalidateJellyfinCatalog } from '@/lib/cache/jellyfin-catalog';
import { invalidateWatchStatus, watchStatusMapSeed } from '@/lib/cache/jellyfin-watch-status-cache';
import { prisma } from '@/lib/db';
import type { JellyfinClient } from '@/lib/jellyfin-client';
import { logger } from '@/lib/logger';
import { can } from '@/lib/permissions';
import { getJellyfinUserContext, isJellyfinUnavailable } from '@/lib/service-helpers';
import { decideForYoutubeVideo, POLICY_VIDEO } from '@/lib/youtube/policy';
import { getYoutubeSettings } from '@/lib/youtube/settings';
import { libraryHiddenFrom } from './library-access';
import { loadSeenVideos } from './feed';
import { decideForVideo } from './policy-store';
import { loadPlayedDates } from './retention';

/** One request's worth of videos, for reading and for marking. */
export const MAX_STATE_VIDEOS = 100;
const JELLYFIN_WRITES_AT_ONCE = 5;

export interface VideoState {
  seen: boolean;
  /** Played in this user's Jellyfin. False when it is not there, or when Jellyfin cannot say. */
  watched: boolean;
  /** Its Jellyfin library is not open to this user, so only Helprr's seen can be marked. */
  hiddenInJellyfin?: true;
  /** Only when asked for: the days after which cleanup may delete it once this user marks it watched. */
  clearsAfterDays?: number;
}

/** What marking did to one video. A half that was asked for and not saved is false. */
export interface MarkResult {
  id: string;
  watched?: boolean;
  seen: boolean;
}

const uniqueIds = (value: unknown): string[] | null => (
  Array.isArray(value) && value.every((id) => typeof id === 'string' && id.length > 0) ? [...new Set(value as string[])] : null
);
const sameJellyfinUser = (a: string | null, b: string | null) => (
  Boolean(a && b) && a!.replaceAll('-', '').toLowerCase() === b!.replaceAll('-', '').toLowerCase()
);

/** Whether this user is the one YouTube's cleanup goes by, on or off. */
async function isYoutubeCleanupViewer(user: User): Promise<boolean> {
  const context = await getJellyfinUserContext(user).catch(() => null);
  return sameJellyfinUser(context?.jellyfinUserId ?? null, (await getYoutubeSettings()).cleanupJellyfinUserId);
}

/** Whether marking a video watched can lead the platform's cleanup to delete it. */
async function watchingCountsForCleanup(user: User, platform: ArchivePlatform): Promise<boolean> {
  // A person runs Twitch's cleanup, and it reads that person's own watched state.
  if (platform === 'TWITCH') return can(user, 'twitch.manage');
  return (await getYoutubeSettings()).autoCleanupEnabled && isYoutubeCleanupViewer(user);
}

/** GET ?ids=a,b: what this user has seen and watched. &cleanup=1 adds what marking them watched would start. */
export async function videoStatesResponse(request: NextRequest, user: User, platform: ArchivePlatform): Promise<NextResponse> {
  const { searchParams } = request.nextUrl;
  const ids = [...new Set((searchParams.get('ids') ?? '').split(',').filter(Boolean))];
  if (ids.length === 0 || ids.length > MAX_STATE_VIDEOS) {
    return NextResponse.json({ error: `ids needs 1 to ${MAX_STATE_VIDEOS} videos` }, { status: 400 });
  }

  const videos = await prisma.creatorVideo.findMany({
    where: { id: { in: ids }, platform },
    select: {
      ...POLICY_VIDEO,
      mediaFiles: { select: { jellyfinItemId: true, keepForever: true } },
    },
  });
  const itemIds = videos.flatMap((video) => video.mediaFiles.flatMap((file) => file.jellyfinItemId ?? []));
  const [played, hidden, seen, cleanup] = await Promise.all([
    loadPlayedDates(user, itemIds),
    itemIds.length > 0 && libraryHiddenFrom(user, platform),
    loadSeenVideos(user.id, videos.map((video) => video.id)),
    searchParams.get('cleanup') === '1' && itemIds.length > 0 && watchingCountsForCleanup(user, platform),
  ]);

  const decide = platform === 'YOUTUBE' ? decideForYoutubeVideo : decideForVideo;
  // Cleanup rules are set by channel and video type, so each pair is worked out once.
  const rules = new Map<string, ReturnType<typeof decide>>();
  const ruleFor = (video: Parameters<typeof decide>[0]) => {
    const key = `${video.creatorId}:${video.type}`;
    const rule = rules.get(key) ?? decide(video);
    rules.set(key, rule);
    return rule;
  };
  const states = await Promise.all(videos.map(async ({ mediaFiles, ...video }): Promise<[string, VideoState]> => {
    const inJellyfin = mediaFiles.filter((file) => file.jellyfinItemId);
    const clearable = cleanup && inJellyfin.some((file) => !file.keepForever);
    const days = clearable ? (await ruleFor(video)).policy.deleteAfterWatchedDays : null;
    return [video.id, {
      seen: seen.has(video.id),
      watched: inJellyfin.length > 0 && inJellyfin.every((file) => played.has(file.jellyfinItemId!)),
      ...(hidden && inJellyfin.length > 0 && { hiddenInJellyfin: true as const }),
      ...(days !== null && { clearsAfterDays: days }),
    }];
  }));
  return NextResponse.json({ states: Object.fromEntries(states) });
}

/**
 * Sets the played state of each video's Jellyfin items, and returns the videos where all of it
 * worked. Items already in that state are left alone: marking again would move the watched date,
 * and unmarking a video that is only part-watched would lose its place.
 */
async function setPlayed(client: JellyfinClient, itemsByVideo: Map<string, string[]>, value: boolean): Promise<Set<string>> {
  const { Items } = await client.queryItems({ Ids: [...itemsByVideo.values()].flat().join(','), Fields: 'UserData', EnableUserData: true });
  // An item missing from the answer is gone from Jellyfin.
  const current = new Map((Items ?? []).map((item) => [item.Id, item.UserData]));
  const now = new Date();
  const setOne = async ([videoId, items]: [string, string[]]) => {
    for (const itemId of items) {
      if (!current.has(itemId)) throw new Error('Not in Jellyfin any more');
      const data = current.get(itemId);
      if (value && !(data?.Played && data.LastPlayedDate)) {
        // Dated now, or an unfinished play from weeks ago would count and cleanup could delete it at once.
        await client.markPlayed(itemId, now);
      } else if (!value && data?.Played) {
        await client.markUnplayed(itemId);
      }
    }
    return videoId;
  };

  const done = new Set<string>();
  const queue = [...itemsByVideo];
  for (let start = 0; start < queue.length; start += JELLYFIN_WRITES_AT_ONCE) {
    const results = await Promise.allSettled(queue.slice(start, start + JELLYFIN_WRITES_AT_ONCE).map(setOne));
    for (const result of results) if (result.status === 'fulfilled') done.add(result.value);
  }
  return done;
}

/** Unseen gets a row too: without one, a file that was saved or deleted would make the video seen again. */
async function setSeen(userId: string, videoIds: string[], value: boolean, scrolled: boolean): Promise<void> {
  if (videoIds.length === 0) return;
  const seenAt = value ? new Date() : null;
  const add = prisma.creatorVideoState.createMany({
    data: videoIds.map((videoId) => ({ userId, videoId, seenAt })),
    skipDuplicates: true,
  });
  // Scrolling past a video never undoes "Mark unseen".
  if (scrolled) {
    await add;
    return;
  }
  await prisma.$transaction([
    prisma.creatorVideoState.updateMany({
      where: { userId, videoId: { in: videoIds }, ...(value && { seenAt: null }) },
      data: { seenAt },
    }),
    add,
  ]);
}

/**
 * POST { value, watched, seen }: marks or unmarks each video. `watched` sets the played state in
 * this user's Jellyfin and seen in Helprr; `seen` sets Helprr alone. Jellyfin goes first, and a
 * video it refuses is left as it was, so nothing says watched that Jellyfin does not.
 * `scrolled`: these were scrolled past in the feed, not marked by hand.
 */
export async function markVideosResponse(request: NextRequest, user: User, platform: ArchivePlatform): Promise<NextResponse> {
  const body = await request.json().catch(() => null) as { value?: unknown; watched?: unknown; seen?: unknown; scrolled?: unknown } | null;
  const watched = uniqueIds(body?.watched ?? []);
  const seen = uniqueIds(body?.seen ?? [])?.filter((id) => !watched?.includes(id));
  const value = body?.value;
  if (typeof value !== 'boolean' || !watched || !seen) {
    return NextResponse.json({ error: 'value and a list of videos are required' }, { status: 400 });
  }
  const ids = [...watched, ...seen];
  if (ids.length === 0 || ids.length > MAX_STATE_VIDEOS) {
    return NextResponse.json({ error: `Mark 1 to ${MAX_STATE_VIDEOS} videos at a time` }, { status: 400 });
  }
  if (watched.length > 0 && !can(user, 'jellyfin.watchedState')) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  const videos = await prisma.creatorVideo.findMany({
    where: { id: { in: ids }, platform },
    select: { id: true, mediaFiles: { where: { jellyfinItemId: { not: null } }, select: { jellyfinItemId: true } } },
  });
  const itemsOf = new Map(videos.map((video) => [video.id, video.mediaFiles.map((file) => file.jellyfinItemId!)]));

  let played = new Set<string>();
  const wanted = new Map(watched.map((id) => [id, itemsOf.get(id) ?? []] as const).filter(([, items]) => items.length > 0));
  if (wanted.size > 0) {
    try {
      const { client, connectionFingerprint, jellyfinUserId } = await getJellyfinUserContext(user);
      played = await setPlayed(client, wanted, value);
      invalidateJellyfinCatalog(user.id);
      await invalidateWatchStatus(watchStatusMapSeed(connectionFingerprint, jellyfinUserId));
    } catch (error) {
      if (isJellyfinUnavailable(error)) return NextResponse.json({ error: 'Jellyfin account not linked' }, { status: 409 });
      logger.warn('Could not set the watched state in Jellyfin', { error: String(error) }, { scope: platform.toLowerCase() });
    }
  }

  const toSave = [...played, ...seen.filter((id) => itemsOf.has(id))];
  let saved = new Set<string>();
  try {
    await setSeen(user.id, toSave, value, value && body?.scrolled === true);
    saved = new Set(toSave);
    // The date shown for automatic cleanup came from that watch, and no sweep clears it while cleanup is off.
    if (!value && played.size > 0 && platform === 'YOUTUBE' && await isYoutubeCleanupViewer(user)) {
      await prisma.archiveMediaFile.updateMany({ where: { platform, videoId: { in: [...played] } }, data: { clearsAt: null } });
    }
  } catch (error) {
    logger.error('Could not save what was marked seen', { error: String(error) }, { scope: platform.toLowerCase() });
  }

  const results: MarkResult[] = [
    ...watched.map((id) => ({ id, watched: played.has(id), seen: saved.has(id) })),
    ...seen.map((id) => ({ id, seen: saved.has(id) })),
  ];
  return NextResponse.json({ results });
}
