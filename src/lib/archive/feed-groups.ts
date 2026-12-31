import type { ArchivePlatform } from '@prisma/client';
import { prisma } from '@/lib/db';
import { feedWhere, loadFeedScope, viewerFlags, type ViewerFlags } from './feed';
import { VIDEO_SELECT, type VideoRow } from './serialize-video';

export const GROUP_SIZE = 10;
export const GROUPS_PER_PAGE = 8;

/**
 * The feed one creator at a time, with the same filters as the plain feed. The creator whose
 * newest video is newest comes first. "New" uses the feed's own New filter, so it matches it.
 */
export async function feedGroups<T>(
  platform: ArchivePlatform,
  userId: string,
  params: URLSearchParams,
  serialize: (video: VideoRow, viewer: ViewerFlags) => T,
) {
  const page = Math.max(1, Math.floor(Number(params.get('page')) || 1));
  const newOnly = new URLSearchParams(params);
  newOnly.set('segment', 'new');
  // Counted as of now, as the badge is, though the list itself may be held still.
  newOnly.delete('asOf');
  newOnly.delete('without');
  const now = new Date();
  const scope = await loadFeedScope(platform, userId);
  const where = feedWhere(scope, params, now);
  const newWhere = feedWhere(scope, newOnly, now);
  const [summary, news] = await Promise.all([
    prisma.creatorVideo.groupBy({ by: ['creatorId'], where, _count: { _all: true }, _max: { sourceCreatedAt: true } }),
    prisma.creatorVideo.groupBy({ by: ['creatorId'], where: newWhere, _count: { _all: true } }),
  ]);
  const ordered = summary.sort((a, b) => (
    (b._max.sourceCreatedAt?.getTime() ?? 0) - (a._max.sourceCreatedAt?.getTime() ?? 0) || a.creatorId.localeCompare(b.creatorId)
  ));
  const newCounts = new Map(news.map((row) => [row.creatorId, row._count._all]));

  const shelves = await Promise.all(ordered.slice((page - 1) * GROUPS_PER_PAGE, page * GROUPS_PER_PAGE).map(async ({ creatorId, _count }) => {
    const videos = await prisma.creatorVideo.findMany({
      where: { AND: [where, { creatorId }] },
      orderBy: [{ sourceCreatedAt: 'desc' }, { id: 'desc' }],
      take: GROUP_SIZE,
      select: VIDEO_SELECT,
    });
    return {
      creator: videos[0]?.creator,
      total: _count._all,
      newCount: newCounts.get(creatorId) ?? 0,
      videos,
    };
  }));
  const flagsOf = await viewerFlags(scope, shelves.flatMap(({ videos }) => videos.map(({ id }) => id)), now);

  return {
    // A video can vanish between the count and the read.
    groups: shelves
      .filter((group) => group.creator)
      .map((group) => ({ ...group, videos: group.videos.map((video) => serialize(video, flagsOf(video.id))) })),
    asOf: now,
    total: ordered.length,
    videoTotal: ordered.reduce((sum, row) => sum + row._count._all, 0),
    page,
    pageSize: GROUPS_PER_PAGE,
  };
}
