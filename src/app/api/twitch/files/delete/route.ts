import { NextRequest, NextResponse } from 'next/server';
import { requireUserCapability } from '@/lib/auth';
import { withApiLogging } from '@/lib/api-logger';
import { deleteFilesResponse } from '@/lib/archive/files-delete';
import { TWITCH } from '@/lib/twitch/platform';

async function postHandler(request: NextRequest): Promise<NextResponse> {
  const auth = await requireUserCapability('twitch.manage');
  if (!auth.ok) return auth.response;
  return deleteFilesResponse(request, auth.user, TWITCH);
}

export const POST = withApiLogging(postHandler, 'api/twitch/files/delete');
