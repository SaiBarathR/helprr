import { NextRequest, NextResponse } from 'next/server';
import { requireUserCapability } from '@/lib/auth';
import { withApiLogging } from '@/lib/api-logger';
import { markAllSeenResponse } from '@/lib/archive/mark-all-seen';
import { YOUTUBE } from '@/lib/youtube/platform';

async function postHandler(request: NextRequest): Promise<NextResponse> {
  const auth = await requireUserCapability('youtube.view');
  if (!auth.ok) return auth.response;
  return markAllSeenResponse(request, auth.user.id, YOUTUBE);
}

export const POST = withApiLogging(postHandler, 'api/youtube/feed/seen');
