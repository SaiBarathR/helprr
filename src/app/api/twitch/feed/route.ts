import { NextRequest, NextResponse } from 'next/server';
import { requireUserCapability } from '@/lib/auth';
import { withApiLogging } from '@/lib/api-logger';
import { prisma } from '@/lib/db';
import { parsePageParams } from '@/lib/pagination';
import { feedCategories, feedWhere, loadFeedScope, viewerFlags } from '@/lib/archive/feed';
import { VIDEO_SELECT } from '@/lib/archive/serialize-video';
import { serializeVideo } from '@/lib/twitch/serialize';
import { TWITCH } from '@/lib/twitch/platform';

async function getHandler(request: NextRequest): Promise<NextResponse> {
  const auth = await requireUserCapability('twitch.view');
  if (!auth.ok) return auth.response;

  const { searchParams } = request.nextUrl;
  const { page, pageSize, skip, take } = parsePageParams(searchParams, { defaultSize: 30, maxSize: 60 });
  const now = new Date();
  const scope = await loadFeedScope(TWITCH, auth.user.id);
  const where = feedWhere(scope, searchParams, now);

  const [videos, total, categories] = await Promise.all([
    prisma.creatorVideo.findMany({
      where,
      orderBy: [{ sourceCreatedAt: 'desc' }, { id: 'desc' }],
      skip,
      take,
      select: VIDEO_SELECT,
    }),
    prisma.creatorVideo.count({ where }),
    feedCategories(TWITCH, auth.user.id),
  ]);

  const flagsOf = await viewerFlags(scope, videos.map(({ id }) => id), now);

  return NextResponse.json({
    categories,
    videos: videos.map((video) => serializeVideo(video, flagsOf(video.id))),
    asOf: now,
    total,
    page,
    pageSize,
  });
}

export const GET = withApiLogging(getHandler, 'api/twitch/feed');
