import type { ArchivePlatform, Prisma, CreatorVideoType } from '@prisma/client';
import { prisma } from '@/lib/db';

const DAY_MS = 86_400_000;
const EXPIRING_WINDOW_MS = 7 * DAY_MS;
const SINCE_DAYS: Record<string, number> = { week: 7, month: 30, quarter: 90 };
const TYPES: Record<ArchivePlatform, Set<string>> = {
  TWITCH: new Set(['ARCHIVE', 'HIGHLIGHT', 'UPLOAD']),
  YOUTUBE: new Set(['UPLOAD', 'ARCHIVE', 'SHORT']),
};
const LENGTHS: Record<string, Prisma.IntFilter> = {
  short: { lt: 3600 },
  medium: { gte: 3600, lt: 3 * 3600 },
  long: { gte: 3 * 3600 },
};

const later = (first: Date | null, second: Date) => (first && first > second ? first : second);

/** A video this old is never new, however long it stays unseen. */
export const NEW_MAX_AGE_DAYS = 90;

/** Something the user follows. `since`: what arrived before it was there already, so it is not new. */
interface FollowedSource {
  id: string;
  since: Date;
  /** The bell: off means no notifications, and its videos do not count as new. */
  bell: boolean;
}

/** What one user follows, and how they want new videos counted. Everything that says "new" starts from this. */
export interface FeedScope {
  platform: ArchivePlatform;
  userId: string;
  creators: FollowedSource[];
  lists: FollowedSource[];
  showNewCounts: boolean;
  downloadedCountsAsSeen: boolean;
}

async function loadCountSettings(userId: string): Promise<Pick<FeedScope, 'showNewCounts' | 'downloadedCountsAsSeen'>> {
  const saved = await prisma.userSettings.findUnique({ where: { userId }, select: { showNewVideoCounts: true, downloadedCountsAsSeen: true } });
  return { showNewCounts: saved?.showNewVideoCounts ?? true, downloadedCountsAsSeen: saved?.downloadedCountsAsSeen ?? true };
}

export async function loadFeedScope(platform: ArchivePlatform, userId: string): Promise<FeedScope> {
  const [subscriptions, lists, settings] = await Promise.all([
    prisma.creatorSubscription.findMany({
      where: { userId, creator: { platform } },
      select: { creatorId: true, createdAt: true, notifyNewVods: true, creator: { select: { baselinedAt: true } } },
    }),
    // Only YouTube has lists, and a list's videos count even when their channel is not followed.
    platform === 'YOUTUBE'
      ? prisma.creatorPlaylistSubscription.findMany({
        where: { userId },
        select: { playlistId: true, createdAt: true, notifyNewVideos: true, playlist: { select: { baselinedAt: true } } },
      })
      : [],
    loadCountSettings(userId),
  ]);
  return {
    platform,
    userId,
    creators: subscriptions.map(({ creatorId, createdAt, notifyNewVods, creator }) => (
      { id: creatorId, since: later(creator.baselinedAt, createdAt), bell: notifyNewVods }
    )),
    lists: lists.map(({ playlistId, createdAt, notifyNewVideos, playlist }) => (
      { id: playlistId, since: later(playlist.baselinedAt, createdAt), bell: notifyNewVideos }
    )),
    ...settings,
  };
}

/** Recent, and announced or added to a list after the user followed its source. */
function arrived({ creators, lists }: Pick<FeedScope, 'creators' | 'lists'>, now: Date): Prisma.CreatorVideoWhereInput {
  // Prisma leaves an empty OR out when it stands beside other conditions, and everything would match.
  if (creators.length === 0 && lists.length === 0) return { id: { in: [] } };
  return {
    sourceCreatedAt: { gte: new Date(now.getTime() - NEW_MAX_AGE_DAYS * DAY_MS) },
    // Not by stream date: a VOD can publish long after its stream began. The baseline
    // stamps what already existed with its own time, so `gt` leaves all of that out.
    OR: [
      ...creators.map(({ id, since }) => ({ creatorId: id, notifiedAt: { gt: since } })),
      // One subquery for every list: one each made PostgreSQL compile the badge query, at 40 ms a poll.
      ...(lists.length > 0
        ? [{ playlists: { some: { OR: lists.map(({ id, since }) => ({ playlistId: id, createdAt: { gt: since } })) } } }]
        : []),
    ],
  };
}

/**
 * Not seen. Seen is a date in the user's state row, or, without such a row, a file that was
 * saved (if they want that) or deleted. A row without a date is "Mark unseen", which wins over both.
 *
 * `asOf` keeps a list still while it is read: what was seen, saved or deleted after it stays listed.
 */
function notSeen({ userId, downloadedCountsAsSeen }: Pick<FeedScope, 'userId' | 'downloadedCountsAsSeen'>, asOf: Date | null = null): Prisma.CreatorVideoWhereInput {
  const before = asOf ? { createdAt: { lte: asOf } } : {};
  return {
    userStates: { none: { userId, seenAt: asOf ? { lte: asOf } : { not: null } } },
    OR: [
      { userStates: { some: { userId, seenAt: null } } },
      // With saved ones seen, a deleted file was seen before it went, whenever that was.
      downloadedCountsAsSeen
        ? { deletedFiles: { none: { kind: 'FILE' } }, mediaFiles: { none: before } }
        : { deletedFiles: { none: { kind: 'FILE', ...before } } },
    ],
  };
}

/** New: arrived through a source with its bell on, and not seen. */
function newConditions(scope: FeedScope, now: Date, asOf: Date | null): Prisma.CreatorVideoWhereInput[] {
  const loud = { creators: scope.creators.filter(({ bell }) => bell), lists: scope.lists.filter(({ bell }) => bell) };
  return [arrived(loud, now), notSeen(scope, asOf)];
}

/**
 * What marking as seen covers: everything that arrived and has no seen date. Wider than New:
 * it includes sources with the bell off, Shorts, and videos a file already makes seen, so
 * switching the bell or a setting back later does not bring back what the user has dealt with.
 */
export function unseenWhere(scope: FeedScope, now: Date, creatorId?: string): Prisma.CreatorVideoWhereInput {
  return {
    AND: [
      { platform: scope.platform, ...(creatorId && { creatorId }) },
      arrived(scope, now),
      { userStates: { none: { userId: scope.userId, OR: [{ seenAt: { not: null } }, { hidden: true }] } } },
    ],
  };
}

function parseAsOf(value: string | null, now: Date): Date | null {
  const asOf = value ? new Date(value) : null;
  return asOf && asOf <= now ? asOf : null;
}

/** Followed creators and lists, minus what the user hid, with the feed's filters. */
export function feedWhere(scope: FeedScope, params: URLSearchParams, now = new Date()): Prisma.CreatorVideoWhereInput {
  const { platform, userId, creators, lists } = scope;
  const creatorIds = creators.map(({ id }) => id);

  const type = params.get('type');
  const streamer = params.get('streamer');
  const length = params.get('length');
  const q = params.get('q')?.trim().slice(0, 100);
  const and: Prisma.CreatorVideoWhereInput[] = [
    { platform },
    lists.length > 0
      ? { OR: [{ creatorId: { in: creatorIds } }, { playlists: { some: { playlistId: { in: lists.map((list) => list.id) } } } }] }
      : { creatorId: { in: creatorIds } },
    { userStates: { none: { userId, hidden: true } } },
    { availability: { not: 'UNAVAILABLE' } },
  ];

  if (params.get('segment') === 'new') {
    and.push(...newConditions(scope, now, parseAsOf(params.get('asOf'), now)));
    // Marked seen by hand since `asOf`: those rows do go.
    const without = params.get('without');
    if (without) and.push({ id: { notIn: without.split(',') } });
  }
  if (type && TYPES[platform].has(type)) and.push({ type: type as CreatorVideoType });
  // Shorts would crowd out everything else, so they only appear when asked for.
  else if (platform === 'YOUTUBE') and.push({ type: { not: 'SHORT' } });
  if (streamer) and.push({ creatorId: streamer });
  const playlist = params.get('playlist');
  if (playlist) and.push({ playlists: { some: { playlistId: playlist } } });
  if (length && LENGTHS[length]) and.push({ durationSeconds: LENGTHS[length] });
  const category = params.get('category');
  if (category) and.push({ category });
  const since = SINCE_DAYS[params.get('since') ?? ''];
  if (since) and.push({ sourceCreatedAt: { gte: new Date(now.getTime() - since * DAY_MS) } });
  if (params.get('notDownloaded') === '1') and.push({ mediaFiles: { none: {} } });
  if (params.get('downloaded') === '1') and.push({ mediaFiles: { some: {} } });
  if (params.get('expiring') === '1') {
    and.push({ estimatedExpiresAt: { gt: now, lte: new Date(now.getTime() + EXPIRING_WINDOW_MS) } });
  }
  if (q) {
    and.push({
      OR: [
        { title: { contains: q, mode: 'insensitive' } },
        { creator: { displayName: { contains: q, mode: 'insensitive' } } },
      ],
    });
  }
  return { AND: and };
}

export async function buildFeedWhere(
  platform: ArchivePlatform,
  userId: string,
  params: URLSearchParams,
  now = new Date(),
): Promise<Prisma.CreatorVideoWhereInput> {
  return feedWhere(await loadFeedScope(platform, userId), params, now);
}

/** The number on the Twitch or YouTube nav item: what the New filter shows, or 0 for someone who turned the counts off. */
export async function countNewVideos(platform: ArchivePlatform, userId: string): Promise<number> {
  const scope = await loadFeedScope(platform, userId);
  if (!scope.showNewCounts) return 0;
  return prisma.creatorVideo.count({ where: feedWhere(scope, new URLSearchParams({ segment: 'new' })) });
}

const idsOf = async (where: Prisma.CreatorVideoWhereInput) => (
  new Set((await prisma.creatorVideo.findMany({ where, select: { id: true } })).map(({ id }) => id))
);

/** Which of these videos this user has seen, by the rules the New count goes by. */
export async function loadSeenVideos(userId: string, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const { downloadedCountsAsSeen } = await loadCountSettings(userId);
  const unseen = await idsOf({ AND: [{ id: { in: ids } }, notSeen({ userId, downloadedCountsAsSeen })] });
  return new Set(ids.filter((id) => !unseen.has(id)));
}

/** What a feed row says about its viewer. */
export interface ViewerFlags {
  seen: boolean;
  /** It is in the count on the Twitch or YouTube item right now. */
  isNew: boolean;
  /** Scrolling past it has something to record. Not so for one marked unseen by hand. */
  unread: boolean;
}

export async function viewerFlags(scope: FeedScope, ids: string[], now = new Date()): Promise<(id: string) => ViewerFlags> {
  if (ids.length === 0) return () => ({ seen: false, isNew: false, unread: false });
  const among = { id: { in: ids } };
  const [unseen, fresh, unread] = await Promise.all([
    idsOf({ AND: [among, notSeen(scope)] }),
    idsOf({ AND: [among, ...newConditions(scope, now, null)] }),
    idsOf({ AND: [among, unseenWhere(scope, now), { userStates: { none: { userId: scope.userId } } }] }),
  ]);
  return (id) => ({ seen: !unseen.has(id), isNew: fresh.has(id), unread: unread.has(id) });
}

/** What the category filter offers. Helix has no category for a video, so older ones have none. */
export async function feedCategories(platform: ArchivePlatform, userId: string): Promise<string[]> {
  const rows = await prisma.creatorVideo.findMany({
    where: { platform, creator: { subscriptions: { some: { userId } } }, category: { not: null } },
    distinct: ['category'],
    orderBy: { category: 'asc' },
    select: { category: true },
    take: 100,
  });
  return rows.map((row) => row.category!);
}
