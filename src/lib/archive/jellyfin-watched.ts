// A saved video someone watched in Jellyfin is seen in Helprr too. Jellyfin tells Helprr
// nothing when that happens, so each person's unseen saved videos are asked about here.
import type { User } from '@prisma/client';
import { prisma } from '@/lib/db';
import { logger } from '@/lib/logger';
import { can } from '@/lib/permissions';
import { noteJobSkipped } from '@/lib/polling-job-report';
import { getJellyfinClientForUser, isJellyfinUnavailable } from '@/lib/service-helpers';
import { TWITCH } from '@/lib/twitch/platform';
import { YOUTUBE } from '@/lib/youtube/platform';
import { loadFeedScope, unseenWhere } from './feed';

const CHECK_EVERY_MS = 3 * 60_000;
/** One request per person: as many item ids as keep its address under 8 KB. More take turns. */
const ITEMS_PER_CHECK = 200;

let lastCheckAt = 0;
/** Where a person with more than one request's worth continues. */
const continueAfter = new Map<string, string>();

export function resetWatchedCheckForTests(): void {
  lastCheckAt = 0;
  continueAfter.clear();
}

/** Every few minutes. An unreachable Jellyfin changes nothing: only its answer marks anything. */
export async function markVideosWatchedInJellyfin(now = new Date()): Promise<void> {
  if (now.getTime() - lastCheckAt < CHECK_EVERY_MS) return noteJobSkipped();
  lastCheckAt = now.getTime();

  const users = await prisma.user.findMany({
    where: {
      status: 'active',
      jellyfinUserId: { not: null },
      OR: [{ creatorSubscriptions: { some: {} } }, { playlistSubscriptions: { some: {} } }],
    },
  });
  for (const user of users) {
    try {
      await checkUser(user, now);
    } catch (error) {
      if (isJellyfinUnavailable(error)) return;
      logger.warn('Could not read what was watched in Jellyfin', {
        userId: user.id,
        reason: error instanceof Error ? error.message : String(error),
      }, { scope: 'polling' });
      // No answer at all: the next person would only wait out the same timeout. Any answer is about this one.
      if (typeof (error as { response?: { status?: unknown } } | null)?.response?.status !== 'number') return;
    }
  }
}

async function checkUser(user: User, now: Date): Promise<void> {
  const platforms = [...(can(user, 'twitch.view') ? [TWITCH] : []), ...(can(user, 'youtube.view') ? [YOUTUBE] : [])];
  if (platforms.length === 0) return;
  const scopes = await Promise.all(platforms.map((platform) => loadFeedScope(platform, user.id)));
  const files = await prisma.archiveMediaFile.findMany({
    where: {
      id: { gt: continueAfter.get(user.id) ?? '' },
      jellyfinItemId: { not: null },
      video: { OR: scopes.map((scope) => unseenWhere(scope, now)) },
    },
    orderBy: { id: 'asc' },
    take: ITEMS_PER_CHECK,
    select: { id: true, videoId: true, jellyfinItemId: true },
  });
  if (files.length === ITEMS_PER_CHECK) continueAfter.set(user.id, files[files.length - 1].id);
  else continueAfter.delete(user.id);
  if (files.length === 0) return;

  const client = await getJellyfinClientForUser(user);
  const { Items } = await client.queryItems({
    Ids: files.map((file) => file.jellyfinItemId).join(','),
    EnableUserData: true,
    EnableImages: false,
    EnableTotalRecordCount: false,
  });
  const played = new Map((Items ?? []).flatMap((item) => (item.UserData?.Played ? [[item.Id, item.UserData.LastPlayedDate] as const] : [])));
  const watched = files.filter((file) => played.has(file.jellyfinItemId!));
  if (watched.length === 0) return;

  await prisma.creatorVideoState.createMany({
    data: watched.map(({ videoId }) => ({ userId: user.id, videoId, seenAt: now })),
    skipDuplicates: true,
  });
  // What is left was marked unseen by hand. That holds until it is watched again.
  for (const { videoId, jellyfinItemId } of watched) {
    const lastPlayed = played.get(jellyfinItemId!);
    if (!lastPlayed) continue;
    await prisma.creatorVideoState.updateMany({
      where: { userId: user.id, videoId, seenAt: null, updatedAt: { lt: new Date(lastPlayed) } },
      data: { seenAt: now },
    });
  }
}
