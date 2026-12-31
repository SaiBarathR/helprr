import { NextRequest, NextResponse } from 'next/server';
import { requireUserCapability } from '@/lib/auth';
import { withApiLogging } from '@/lib/api-logger';
import { markVideosResponse, videoStatesResponse } from '@/lib/archive/video-state';
import { TWITCH } from '@/lib/twitch/platform';

async function getHandler(request: NextRequest): Promise<NextResponse> {
  const auth = await requireUserCapability('twitch.view');
  if (!auth.ok) return auth.response;
  return videoStatesResponse(request, auth.user, TWITCH);
}

/** Watched also needs jellyfin.watchedState, checked with the request. */
async function postHandler(request: NextRequest): Promise<NextResponse> {
  const auth = await requireUserCapability('twitch.view');
  if (!auth.ok) return auth.response;
  return markVideosResponse(request, auth.user, TWITCH);
}

export const GET = withApiLogging(getHandler, 'api/twitch/videos/state');
export const POST = withApiLogging(postHandler, 'api/twitch/videos/state');
