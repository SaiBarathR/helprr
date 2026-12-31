import { NextRequest, NextResponse } from 'next/server';
import { requireUserCapability } from '@/lib/auth';
import { withApiLogging } from '@/lib/api-logger';
import { deleteFilesResponse } from '@/lib/archive/files-delete';
import { YOUTUBE } from '@/lib/youtube/platform';

async function postHandler(request: NextRequest): Promise<NextResponse> {
  const auth = await requireUserCapability('youtube.manage');
  if (!auth.ok) return auth.response;
  return deleteFilesResponse(request, auth.user, YOUTUBE);
}

export const POST = withApiLogging(postHandler, 'api/youtube/files/delete');
