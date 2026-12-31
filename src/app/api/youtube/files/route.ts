import { NextRequest, NextResponse } from 'next/server';
import { requireUserCapability } from '@/lib/auth';
import { withApiLogging } from '@/lib/api-logger';
import { prisma } from '@/lib/db';
import { parsePageParams } from '@/lib/pagination';
import { buildFileWhere, listFiles, serializerFor } from '@/lib/archive/files';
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
  const serialize = await serializerFor(auth.user, files, YOUTUBE);
  return NextResponse.json({
    files: files.map(serialize),
    total,
    page,
    pageSize,
  });
}

export const GET = withApiLogging(getHandler, 'api/youtube/files');
