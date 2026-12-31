import { NextRequest, NextResponse } from 'next/server';
import { requireUserCapability } from '@/lib/auth';
import { withApiLogging } from '@/lib/api-logger';
import { markAllSeenResponse } from '@/lib/archive/mark-all-seen';
import { TWITCH } from '@/lib/twitch/platform';

async function postHandler(request: NextRequest): Promise<NextResponse> {
  const auth = await requireUserCapability('twitch.view');
  if (!auth.ok) return auth.response;
  return markAllSeenResponse(request, auth.user.id, TWITCH);
}

export const POST = withApiLogging(postHandler, 'api/twitch/feed/seen');
