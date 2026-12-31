import { NextRequest, NextResponse } from 'next/server';
import { getSonarrClient } from '@/lib/service-helpers';
import { requireUserAllCapabilities } from '@/lib/auth';
import { withApiLogging } from '@/lib/api-logger';
import { upstreamErrorResponse } from '@/lib/api-error';
import { grabErrorResponse, parseSonarrGrab } from '@/lib/arr-grab';
import { arrReleaseInstance, resolveReleaseToken, withReleaseTokens } from '@/lib/release-tokens';
import { SEARCHED_INSTANCE_HEADER } from '@/lib/release-search';

async function getHandler(request: NextRequest) {
  const auth = await requireUserAllCapabilities(['activity.manage', 'series.view']);
  if (!auth.ok) return auth.response;

  try {
    const { searchParams } = new URL(request.url);
    const episodeId = searchParams.get('episodeId');
    const seriesId = searchParams.get('seriesId');
    const seasonNumber = searchParams.get('seasonNumber');

    if (!episodeId && !seriesId) {
      return NextResponse.json({ error: 'episodeId or seriesId is required' }, { status: 400 });
    }

    // Resolved once, so the tokens are scoped to the instance that was searched.
    const instance = await arrReleaseInstance('sonarr', request.nextUrl.searchParams.get('instanceId') ?? undefined);
    const client = await getSonarrClient(instance.id);
    const params: { episodeId?: number; seriesId?: number; seasonNumber?: number } = {};
    if (episodeId) {
      params.episodeId = Number(episodeId);
    } else {
      params.seriesId = Number(seriesId);
      if (seasonNumber !== null) {
        params.seasonNumber = Number(seasonNumber);
      }
    }

    const releases = await client.getReleases(params);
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
 * shapes `parseSonarrGrab` accepts: plain `{ guid, indexerId }`, with the
 * searched episode (`episodeId`) or season (`seriesId`, `seasonNumber`) for a
 * release Sonarr couldn't match, or a Manual grab (`shouldOverride`), each with
 * an optional `downloadClientId`. 400 for anything else; known Sonarr refusals
 * come back in Helprr's words with a `code` (see `grabErrorResponse`).
 */
async function postHandler(request: NextRequest) {
  const auth = await requireUserAllCapabilities(['activity.manage', 'series.view']);
  if (!auth.ok) return auth.response;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }
  const parsed = parseSonarrGrab(body);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });

  try {
    const instance = await arrReleaseInstance('sonarr', request.nextUrl.searchParams.get('instanceId') ?? undefined);
    // A token from this user's search here (release-tokens); gone after 30 minutes, like the *arr's own cache.
    const release = await resolveReleaseToken(instance.scope, auth.user.id, parsed.request.guid);
    if (!release) return NextResponse.json({ error: 'This result has expired. Search again.', code: 'expired' }, { status: 410 });
    const client = await getSonarrClient(instance.id);
    await client.grabRelease({ ...parsed.request, guid: release.guid, indexerId: release.indexerId });
    return NextResponse.json({ success: true });
  } catch (error) {
    return grabErrorResponse(error, 'sonarr');
  }
}

export const GET = withApiLogging(getHandler, 'api/sonarr/release');
export const POST = withApiLogging(postHandler, 'api/sonarr/release');
