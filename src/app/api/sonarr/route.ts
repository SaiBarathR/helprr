import { NextRequest, NextResponse } from 'next/server';
import { getSonarrClient, getSonarrClients } from '@/lib/service-helpers';
import { resolveConnection } from '@/lib/arr-instances';
import { getConnectionHeaders } from '@/lib/service-connection-secrets';
import { SonarrClient } from '@/lib/sonarr-client';
import { requireUserCapability } from '@/lib/auth';
import { guardLibraryAdd } from '@/lib/library-edit-guard';
import type { SonarrSeries, SonarrSeriesListItem } from '@/types';
import { logApiDuration } from '@/lib/server-perf';
import { withApiLogging } from '@/lib/api-logger';
import { getCachedTaggedLibrary, getCachedTaggedLibraryJsonResponse, invalidateTaggedLibrary } from '@/lib/cache/tagged-library';
import { getInstanceLabelMaps, labelsFor } from '@/lib/cache/reference-labels';

const SONARR_CACHE_HEADERS = {
  // Revalidate every read instead of replaying a stale copy: a browser cache is per-device
  // and can't be busted by a mutation (here or on another device), so max-age would keep
  // serving a deleted/added series until it expires. The server answers fast from Redis.
  'Cache-Control': 'private, no-cache',
  // Partition the private cache by session cookie so a capability-gated response can't be
  // replayed from the browser cache to a different (or logged-out) user within the TTL.
  'Vary': 'Cookie',
} as const;

function toListItem(series: SonarrSeries): SonarrSeriesListItem {
  return {
    id: series.id,
    title: series.title,
    sortTitle: series.sortTitle,
    status: series.status,
    overview: series.overview,
    network: series.network,
    images: series.images.filter((img) => img.coverType === 'poster').slice(0, 1),
    year: series.year,
    path: series.path,
    rootFolderPath: series.rootFolderPath,
    qualityProfileId: series.qualityProfileId,
    monitored: series.monitored,
    runtime: series.runtime,
    genres: series.genres,
    tags: series.tags,
    added: series.added,
    ratings: series.ratings,
    originalLanguage: series.originalLanguage,
    nextAiring: series.nextAiring,
    previousAiring: series.previousAiring,
    statistics: series.statistics,
    seriesType: series.seriesType,
  };
}

async function getHandler(request: NextRequest) {
  const startedAt = performance.now();
  const auth = await requireUserCapability('series.view');
  if (!auth.ok) {
    logApiDuration('GET /api/sonarr', startedAt, { method: 'GET', failed: true, authError: true });
    return auth.response;
  }

  try {
    const full = request.nextUrl.searchParams.get('full') === 'true';
    const instanceId = request.nextUrl.searchParams.get('instanceId') ?? undefined;
    const cacheKeySeed = instanceId ?? 'all';

    // Resolve connections lazily and at most once. getCachedTaggedLibrary only calls
    // getInstances on a cache MISS, and only the slim path needs them (for labels), so a
    // ?full=true or slim cache hit that never touches labels does zero DB/client work.
    let instancesPromise:
      | Promise<{ connection: { id: string; label: string }; client: SonarrClient }[]>
      | undefined;
    const resolveInstances = () =>
      (instancesPromise ??= instanceId
        ? resolveConnection('SONARR', instanceId).then((conn) => [
            { connection: conn, client: new SonarrClient(conn.url, conn.apiKey, getConnectionHeaders(conn)) },
          ])
        : getSonarrClients());

    const { response, cached, itemCount } = await getCachedTaggedLibraryJsonResponse(request, SONARR_CACHE_HEADERS, {
      scope: 'sonarr',
      cacheKeySeed,
      projectionKey: full ? 'full' : 'list',
      buildPayload: async () => {
        // Labels load alongside the library, so a slow instance costs one timeout, not two.
        const labelMapsPromise = full ? null : resolveInstances().then((instances) => getInstanceLabelMaps('sonarr', instances));
        // Awaited below; if the library read throws first, this must not reject unhandled.
        labelMapsPromise?.catch(() => {});
        // Cache the raw tagged library (full objects) so both ?full=true and the slim list
        // view are served from one entry. Authorized callers all get identical bytes (binary
        // capability gate), so no per-user filtering is needed after the read.
        const { items: tagged, complete, available } = await getCachedTaggedLibrary({
          scope: 'sonarr',
          cacheKeySeed,
          getInstances: resolveInstances,
          fetchOne: (client) => client.getSeries(),
        });
        // Every configured instance failed: an error, not an empty library.
        if (!available && (await resolveInstances()).length > 0) throw new Error('No Sonarr instance answered');
        if (full) return { payload: tagged, itemCount: tagged.length, cacheable: complete };

        // Resolve quality-profile / tag IDs to names against each item's OWN instance, so a
        // series from a non-default Sonarr isn't mislabelled by the default instance's lookup.
        const labelMaps = await labelMapsPromise!;
        return {
          itemCount: tagged.length,
          cacheable: complete && [...labelMaps.values()].every((map) => map.complete !== false),
          payload: tagged.map((s) => ({
            ...toListItem(s),
            instanceId: s.instanceId,
            instanceLabel: s.instanceLabel,
            ...labelsFor(labelMaps, s.instanceId, { qualityProfileId: s.qualityProfileId, tags: s.tags }),
          })),
        };
      },
    });

    logApiDuration('GET /api/sonarr', startedAt, { method: 'GET', full, seriesCount: itemCount, cached });
    return response;
  } catch (error) {
    logApiDuration('GET /api/sonarr', startedAt, { method: 'GET', failed: true });
    console.error('Failed to fetch series:', error);
    return NextResponse.json({ error: 'Failed to fetch series' }, { status: 500 });
  }
}

async function postHandler(request: Request) {
  const auth = await requireUserCapability('series.add');
  if (!auth.ok) return auth.response;

  try {
    const body = await request.json();
    const refused = guardLibraryAdd(auth.user, body);
    if (refused) return refused;
    const instanceId = typeof body.instanceId === 'string' ? body.instanceId : undefined;
    const client = await getSonarrClient(instanceId);
    const result = await client.addSeries(body);
    await invalidateTaggedLibrary('sonarr', instanceId);
    return NextResponse.json(result);
  } catch (error) {
    console.error('Failed to add series:', error);
    return NextResponse.json({ error: 'Failed to add series' }, { status: 500 });
  }
}

export const GET = withApiLogging(getHandler, 'api/sonarr');
export const POST = withApiLogging(postHandler, 'api/sonarr');
