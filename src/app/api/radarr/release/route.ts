import { NextRequest, NextResponse } from 'next/server';
import { getRadarrClient } from '@/lib/service-helpers';
import { requireUserAllCapabilities } from '@/lib/auth';
import { withApiLogging } from '@/lib/api-logger';
import { upstreamErrorResponse } from '@/lib/api-error';
import { grabErrorResponse, parseRadarrGrab } from '@/lib/arr-grab';
import { arrReleaseInstance, resolveReleaseToken, withReleaseTokens } from '@/lib/release-tokens';
import { SEARCHED_INSTANCE_HEADER } from '@/lib/release-search';

async function getHandler(request: NextRequest): Promise<NextResponse> {
  const auth = await requireUserAllCapabilities(['activity.manage', 'movies.view']);
  if (!auth.ok) return auth.response;

  try {
    const { searchParams } = new URL(request.url);
    const movieId = searchParams.get('movieId');

    if (!movieId || !/^\d+$/.test(movieId)) {
      return NextResponse.json(
        { error: 'movieId must be a positive integer' },
        { status: 400 }
      );
    }
    const movieIdNum = Number(movieId);
    if (!Number.isInteger(movieIdNum) || movieIdNum <= 0) {
      return NextResponse.json(
        { error: 'movieId must be a positive integer' },
        { status: 400 }
      );
    }

    // Resolved once, so the tokens are scoped to the instance that was searched.
    const instance = await arrReleaseInstance('radarr', request.nextUrl.searchParams.get('instanceId') ?? undefined);
    const client = await getRadarrClient(instance.id);
    const releases = await client.getReleases(movieIdNum);
    // The browser gets a token per release, not its guid: a guid can be a download link with a passkey.
    return NextResponse.json(await withReleaseTokens(instance.scope, auth.user.id, releases), {
      headers: { [SEARCHED_INSTANCE_HEADER]: instance.id },
    });
  } catch (error) {
    return upstreamErrorResponse(error, 'Failed to search releases');
  }
}

/**
 * Grabs a release from the last interactive search. The body is one of the
 * shapes `parseRadarrGrab` accepts: plain `{ guid, indexerId }`, with the
 * searched movie (`movieId`) for a release Radarr couldn't match, or a Manual
 * grab (`shouldOverride`), each with
 * an optional `downloadClientId`. 400 for anything else; known Radarr refusals
 * come back in Helprr's words with a `code` (see `grabErrorResponse`).
 */
async function postHandler(request: NextRequest) {
  const auth = await requireUserAllCapabilities(['activity.manage', 'movies.view']);
  if (!auth.ok) return auth.response;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }
  const parsed = parseRadarrGrab(body);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });

  try {
    const instance = await arrReleaseInstance('radarr', request.nextUrl.searchParams.get('instanceId') ?? undefined);
    // A token from this user's search here (release-tokens); gone after 30 minutes, like the *arr's own cache.
    const release = await resolveReleaseToken(instance.scope, auth.user.id, parsed.request.guid);
    if (!release) return NextResponse.json({ error: 'This result has expired. Search again.', code: 'expired' }, { status: 410 });
    const client = await getRadarrClient(instance.id);
    await client.grabRelease({ ...parsed.request, guid: release.guid, indexerId: release.indexerId });
    return NextResponse.json({ success: true });
  } catch (error) {
    return grabErrorResponse(error, 'radarr');
  }
}

export const GET = withApiLogging(getHandler, 'api/radarr/release');
export const POST = withApiLogging(postHandler, 'api/radarr/release');
