import { NextRequest, NextResponse } from 'next/server';
import { requireUserCapability } from '@/lib/auth';
import { withApiLogging } from '@/lib/api-logger';
import { markVideosResponse, videoStatesResponse } from '@/lib/archive/video-state';
import { YOUTUBE } from '@/lib/youtube/platform';

async function getHandler(request: NextRequest): Promise<NextResponse> {
  const auth = await requireUserCapability('youtube.view');
  if (!auth.ok) return auth.response;
  return videoStatesResponse(request, auth.user, YOUTUBE);
}

/** Watched also needs jellyfin.watchedState, checked with the request. */
async function postHandler(request: NextRequest): Promise<NextResponse> {
  const auth = await requireUserCapability('youtube.view');
  if (!auth.ok) return auth.response;
  return markVideosResponse(request, auth.user, YOUTUBE);
}

export const GET = withApiLogging(getHandler, 'api/youtube/videos/state');
export const POST = withApiLogging(postHandler, 'api/youtube/videos/state');
