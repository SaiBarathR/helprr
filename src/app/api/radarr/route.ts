import { NextRequest, NextResponse } from 'next/server';
import { getRadarrClient, getRadarrClients } from '@/lib/service-helpers';
import { resolveConnection } from '@/lib/arr-instances';
import { getConnectionHeaders } from '@/lib/service-connection-secrets';
import { RadarrClient } from '@/lib/radarr-client';
import { requireUserCapability } from '@/lib/auth';
import { guardLibraryAdd } from '@/lib/library-edit-guard';
import type { RadarrMovie, RadarrMovieListItem } from '@/types';
import { logApiDuration } from '@/lib/server-perf';
import { withApiLogging } from '@/lib/api-logger';
import { getCachedTaggedLibrary, getCachedTaggedLibraryJsonResponse, invalidateTaggedLibrary } from '@/lib/cache/tagged-library';
import { getInstanceLabelMaps, labelsFor } from '@/lib/cache/reference-labels';
import { upstreamErrorResponse } from '@/lib/api-error';

const RADARR_CACHE_HEADERS = {
  // Revalidate every read instead of replaying a stale copy: a browser cache is per-device
  // and can't be busted by a mutation (here or on another device), so max-age would keep
  // serving a deleted/added movie until it expires. The server answers fast from Redis.
  'Cache-Control': 'private, no-cache',
  // Partition the private cache by session cookie so a capability-gated response can't be
  // replayed from the browser cache to a different (or logged-out) user within the TTL.
  'Vary': 'Cookie',
} as const;

function toListItem(movie: RadarrMovie): RadarrMovieListItem {
  const poster = movie.images.find((img) => img.coverType === 'poster');
  return {
    id: movie.id,
    title: movie.title,
    sortTitle: movie.sortTitle,
    originalTitle: movie.originalTitle,
    originalLanguage: movie.originalLanguage,
    sizeOnDisk: movie.sizeOnDisk,
    status: movie.status,
    overview: movie.overview,
    inCinemas: movie.inCinemas,
    physicalRelease: movie.physicalRelease,
    digitalRelease: movie.digitalRelease,
    images: poster ? [poster] : [],
    year: movie.year,
    hasFile: movie.hasFile,
    path: movie.path,
    rootFolderPath: movie.rootFolderPath,
    qualityProfileId: movie.qualityProfileId,
    monitored: movie.monitored,
    runtime: movie.runtime,
    genres: movie.genres,
    tags: movie.tags,
    added: movie.added,
    ratings: movie.ratings,
    popularity: movie.popularity,
    studio: movie.studio,
    certification: movie.certification,
    qualityCutoffNotMet: movie.hasFile && movie.movieFile?.qualityCutoffNotMet === true,
  };
}

async function getHandler(request: NextRequest) {
  const auth = await requireUserCapability('movies.view');
  if (!auth.ok) return auth.response;
  const startedAt = performance.now();

  try {
    const full = request.nextUrl.searchParams.get('full') === 'true';
    const instanceId = request.nextUrl.searchParams.get('instanceId') ?? undefined;
    const cacheKeySeed = instanceId ?? 'all';

    // Resolve connections lazily and at most once. getCachedTaggedLibrary only calls
    // getInstances on a cache MISS, and only the slim path needs them (for labels), so a
    // ?full=true or slim cache hit that never touches labels does zero DB/client work.
    let instancesPromise:
      | Promise<{ connection: { id: string; label: string }; client: RadarrClient }[]>
      | undefined;
    const resolveInstances = () =>
      (instancesPromise ??= instanceId
        ? resolveConnection('RADARR', instanceId).then((conn) => [
            { connection: conn, client: new RadarrClient(conn.url, conn.apiKey, getConnectionHeaders(conn)) },
          ])
        : getRadarrClients());

    const { response, cached, itemCount } = await getCachedTaggedLibraryJsonResponse(request, RADARR_CACHE_HEADERS, {
      scope: 'radarr',
      cacheKeySeed,
      projectionKey: full ? 'full' : 'list',
      buildPayload: async () => {
        // Labels load alongside the library, so a slow instance costs one timeout, not two.
        const labelMapsPromise = full ? null : resolveInstances().then((instances) => getInstanceLabelMaps('radarr', instances));
        // Awaited below; if the library read throws first, this must not reject unhandled.
        labelMapsPromise?.catch(() => {});
        // Cache the raw tagged library (full objects) so both ?full=true and the slim list
        // view are served from one entry. Authorized callers all get identical bytes (binary
        // capability gate), so no per-user filtering is needed after the read.
        const { items: tagged, complete, available } = await getCachedTaggedLibrary({
          scope: 'radarr',
          cacheKeySeed,
          getInstances: resolveInstances,
          fetchOne: (client) => client.getMovies(),
        });
        // Every configured instance failed: an error, not an empty library.
        if (!available && (await resolveInstances()).length > 0) throw new Error('No Radarr instance answered');
        if (full) return { payload: tagged, itemCount: tagged.length, cacheable: complete };

        // Resolve quality-profile / tag IDs to names against each item's OWN instance, so a
        // movie from a non-default Radarr isn't mislabelled by the default instance's lookup.
        const labelMaps = await labelMapsPromise!;
        return {
          itemCount: tagged.length,
          cacheable: complete && [...labelMaps.values()].every((map) => map.complete !== false),
          payload: tagged.map((m) => ({
            ...toListItem(m),
            instanceId: m.instanceId,
            instanceLabel: m.instanceLabel,
            ...labelsFor(labelMaps, m.instanceId, { qualityProfileId: m.qualityProfileId, tags: m.tags }),
          })),
        };
      },
    });

    logApiDuration('/api/radarr', startedAt, {
      method: 'GET',
      full,
      movieCount: itemCount,
      cached,
    });
    return response;
  } catch (error) {
    logApiDuration('/api/radarr', startedAt, { method: 'GET', failed: true });
    return upstreamErrorResponse(error, 'Failed to fetch movies');
  }
}

async function postHandler(request: Request) {
  const auth = await requireUserCapability('movies.add');
  if (!auth.ok) return auth.response;
  const startedAt = performance.now();

  try {
    const body = await request.json();
    const refused = guardLibraryAdd(auth.user, body);
    if (refused) return refused;
    const instanceId = typeof body.instanceId === 'string' ? body.instanceId : undefined;
    const client = await getRadarrClient(instanceId);
    const result = await client.addMovie(body);
    await invalidateTaggedLibrary('radarr', instanceId);
    logApiDuration('/api/radarr', startedAt, { method: 'POST' });
    return NextResponse.json(result);
  } catch (error) {
    logApiDuration('/api/radarr', startedAt, { method: 'POST', failed: true });
    return upstreamErrorResponse(error, 'Failed to add movie');
  }
}

export const GET = withApiLogging(getHandler, 'api/radarr');
export const POST = withApiLogging(postHandler, 'api/radarr');
