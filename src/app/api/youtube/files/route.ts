import { NextRequest, NextResponse } from 'next/server';
import { requireUserCapability } from '@/lib/auth';
import { withApiLogging } from '@/lib/api-logger';
import { prisma } from '@/lib/db';
import { parsePageParams } from '@/lib/pagination';
import { buildFileWhere, listFiles, loadSeenVideoIds, serializeFile } from '@/lib/archive/files';
import { loadPlayedDates } from '@/lib/archive/retention';
import { YOUTUBE } from '@/lib/youtube/platform';

async function getHandler(request: NextRequest): Promise<NextResponse> {
  const auth = await requireUserCapability('youtube.view');
  if (!auth.ok) return auth.response;

  const { searchParams } = request.nextUrl;
  const { page, pageSize, skip, take } = parsePageParams(searchParams, { defaultSize: 30, maxSize: 60 });
  const where = buildFileWhere(searchParams, YOUTUBE);
  const [files, total] = await Promise.all([
    listFiles(where, YOUTUBE, searchParams.get('sort'), skip, take),
    prisma.archiveMediaFile.count({ where }),
  ]);
  const [played, seen] = await Promise.all([
    loadPlayedDates(auth.user, files.flatMap((file) => file.jellyfinItemId ?? [])),
    loadSeenVideoIds(auth.user.id, files.map((file) => file.videoId)),
  ]);
  return NextResponse.json({
    files: files.map((file) => serializeFile(file, file.jellyfinItemId ? played.get(file.jellyfinItemId) : undefined, seen.has(file.videoId))),
    total,
    page,
    pageSize,
  });
}

export const GET = withApiLogging(getHandler, 'api/youtube/files');
