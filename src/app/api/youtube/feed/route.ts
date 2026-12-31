import { NextRequest, NextResponse } from 'next/server';
import { requireUserCapability } from '@/lib/auth';
import { withApiLogging } from '@/lib/api-logger';
import { prisma } from '@/lib/db';
import { feedWhere, loadFeedScope, viewerFlags } from '@/lib/archive/feed';
import { serializeVideoRow, VIDEO_SELECT } from '@/lib/archive/serialize-video';
import { parsePageParams } from '@/lib/pagination';
import { YOUTUBE } from '@/lib/youtube/platform';

async function getHandler(request: NextRequest): Promise<NextResponse> {
  const auth = await requireUserCapability('youtube.view');
  if (!auth.ok) return auth.response;

  const { searchParams } = request.nextUrl;
  const { page, pageSize, skip, take } = parsePageParams(searchParams, { defaultSize: 30, maxSize: 60 });
  const now = new Date();
  const scope = await loadFeedScope(YOUTUBE, auth.user.id);
  const where = feedWhere(scope, searchParams, now);

  const [videos, total] = await Promise.all([
    prisma.creatorVideo.findMany({
      where,
      orderBy: [{ sourceCreatedAt: 'desc' }, { id: 'desc' }],
      skip,
      take,
      select: VIDEO_SELECT,
    }),
    prisma.creatorVideo.count({ where }),
  ]);

  const flagsOf = await viewerFlags(scope, videos.map(({ id }) => id), now);

  return NextResponse.json({
    videos: videos.map((video) => serializeVideoRow(video, flagsOf(video.id))),
    asOf: now,
    total,
    page,
    pageSize,
  });
}

export const GET = withApiLogging(getHandler, 'api/youtube/feed');
