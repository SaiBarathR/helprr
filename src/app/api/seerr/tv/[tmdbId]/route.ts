import { NextRequest, NextResponse } from 'next/server';
import { getSeerrClient } from '@/lib/service-helpers';
import { requireUserCapability } from '@/lib/auth';
import { withApiLogging } from '@/lib/api-logger';
import { upstreamErrorResponse } from '@/lib/api-error';

// Season list (numbers + episode counts + per-season Seerr status) for the
// series request/approve modal's season-selection table.
async function getHandler(
  request: NextRequest,
  { params }: { params: Promise<{ tmdbId: string }> }
): Promise<NextResponse> {
  const auth = await requireUserCapability('requests.view');
  if (!auth.ok) return auth.response;

  const { tmdbId: raw } = await params;
  const tmdbId = Number.parseInt(raw, 10);
  if (!Number.isInteger(tmdbId) || tmdbId <= 0) {
    return NextResponse.json({ error: 'Invalid tmdbId' }, { status: 400 });
  }

  try {
    const client = await getSeerrClient();
    const seasons = await client.getTvSeasons(tmdbId, request.nextUrl.searchParams.get('is4k') === 'true');
    return NextResponse.json({ seasons });
  } catch (error) {
    return upstreamErrorResponse(error, 'Failed to load seasons');
  }
}

export const GET = withApiLogging(getHandler, 'api/seerr/tv/[tmdbId]');
