import { NextRequest, NextResponse } from 'next/server';
import { getSonarrClient } from '@/lib/service-helpers';
import { requireUserAllCapabilities } from '@/lib/auth';
import { withApiLogging } from '@/lib/api-logger';
import { upstreamErrorResponse } from '@/lib/api-error';
import { checkOwnership, coercePositiveInt, coercePositiveIntArray } from '@/lib/manage-files-guard';
import { can } from '@/lib/permissions';

async function postHandler(request: NextRequest) {
  // Commands (search / refresh / rename) are activity-management actions;
  // members are read-only here. ManualImport is deliberately not one of them:
  // it moves whatever path it is handed, so imports go through the routes that
  // check the paths and write the audit row (/api/activity/manualimport and
  // /api/sonarr/manualimport/import).
  const auth = await requireUserAllCapabilities(['activity.manage', 'series.view']);
  if (!auth.ok) return auth.response;

  try {
    const body = await request.json();
    const instanceId = request.nextUrl.searchParams.get('instanceId') ?? undefined;
    const client = await getSonarrClient(instanceId);

    let result;
    // Data-mutating commands routed here must also be listed in MUTATING_COMMANDS
    // (lib/cache/tagged-library.ts), or their completion won't drop the Redis caches.
    // Renaming moves files on disk, so Organize and per-file rename also need
    // the series file capability, checked before anything is sent.
    if ((body.name === 'RenameSeries' || body.name === 'RenameFiles') && !can(auth.user, 'series.manageFiles')) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
    // Every branch that names titles checks its ids: Sonarr runs an EpisodeSearch
    // or RefreshSeries without them on nothing or on the whole library. Library-wide
    // commands are admin-only, in /api/sonarr/library-command.
    switch (body.name) {
      case 'EpisodeSearch': {
        const episodeIds = coercePositiveIntArray(body.episodeIds);
        if (!episodeIds) {
          return NextResponse.json(
            { error: 'episodeIds must be a non-empty array of positive integers' },
            { status: 400 }
          );
        }
        result = await client.searchEpisode(episodeIds);
        break;
      }
      case 'MissingEpisodeSearch':
        result = await client.searchWanted('missing');
        break;
      case 'CutoffUnmetEpisodeSearch':
        result = await client.searchWanted('cutoff');
        break;
      case 'SeasonSearch': {
        const seriesId = coercePositiveInt(body.seriesId);
        // Season 0 is Specials.
        const seasonNumber = Number.isInteger(body.seasonNumber) && body.seasonNumber >= 0 ? body.seasonNumber as number : null;
        if (!seriesId || seasonNumber === null) {
          return NextResponse.json(
            { error: 'seriesId must be a positive integer and seasonNumber a whole number' },
            { status: 400 }
          );
        }
        result = await client.searchSeason(seriesId, seasonNumber);
        break;
      }
      case 'SeriesSearch':
        // Sonarr has no multi-series search command, so a bulk request fans out
        // one SeriesSearch per id; single-id callers keep the legacy `seriesId`.
        if (Array.isArray(body.seriesIds)) {
          const seriesIds: unknown[] = body.seriesIds;
          if (seriesIds.length === 0 || !seriesIds.every((x) => Number.isInteger(x) && (x as number) > 0)) {
            return NextResponse.json(
              { error: 'seriesIds must be a non-empty array of positive integers' },
              { status: 400 }
            );
          }
          // Fan out in bounded batches so selecting a large library doesn't fire
          // hundreds of concurrent searches at the Sonarr instance at once.
          const ids = seriesIds as number[];
          let ok = 0;
          let fail = 0;
          for (let i = 0; i < ids.length; i += 5) {
            const batch = ids.slice(i, i + 5);
            const settled = await Promise.allSettled(batch.map((id) => client.searchSeries(id)));
            for (const outcome of settled) {
              if (outcome.status === 'fulfilled') ok++;
              else fail++;
            }
          }
          result = { ok, fail };
        } else {
          if (!Number.isInteger(body.seriesId) || (body.seriesId as number) <= 0) {
            return NextResponse.json(
              { error: 'seriesId must be a positive integer' },
              { status: 400 }
            );
          }
          result = await client.searchSeries(body.seriesId as number);
        }
        break;
      case 'RefreshSeries': {
        const seriesId = coercePositiveInt(body.seriesId);
        if (!seriesId) {
          return NextResponse.json(
            { error: 'seriesId must be a positive integer' },
            { status: 400 }
          );
        }
        result = await client.refreshSeries(seriesId);
        break;
      }
      case 'RefreshMonitoredDownloads':
        result = await client.refreshMonitoredDownloads();
        break;
      case 'RenameSeries': {
        // Bulk Organize sends `seriesIds`; a single-id caller may still send `seriesId`.
        const legacyId = coercePositiveInt(body.seriesId);
        const seriesIds = body.seriesIds !== undefined
          ? coercePositiveIntArray(body.seriesIds)
          : legacyId ? [legacyId] : null;
        if (!seriesIds) {
          return NextResponse.json(
            { error: 'seriesIds must be a non-empty array of positive integers' },
            { status: 400 }
          );
        }
        result = await client.renameSeries(seriesIds);
        break;
      }
      case 'RenameFiles': {
        if (!Array.isArray(body.files) || body.files.length === 0) {
          return NextResponse.json(
            { error: 'files must be a non-empty array' },
            { status: 400 }
          );
        }
        const seriesId = coercePositiveInt(body.seriesId);
        const files = coercePositiveIntArray(body.files);
        if (!seriesId || !files) {
          return NextResponse.json(
            { error: 'seriesId and files must be positive integers' },
            { status: 400 }
          );
        }
        // Sonarr renames whatever file ids it is handed, under the series it is
        // handed: it does not check that they belong together. So check here,
        // as the file manager's edit and delete routes do.
        const owned = checkOwnership(files, await client.getEpisodeFiles(seriesId));
        if (!owned.ok) {
          return NextResponse.json(
            { error: `Episode file id(s) not in series ${seriesId}: ${owned.missing.join(', ')}` },
            { status: 400 }
          );
        }
        result = await client.renameFiles(seriesId, files);
        break;
      }
      default:
        return NextResponse.json(
          { error: `Unknown command: ${body.name}` },
          { status: 400 }
        );
    }

    return NextResponse.json(result);
  } catch (error) {
    return upstreamErrorResponse(error, 'Failed to execute command');
  }
}

export const POST = withApiLogging(postHandler, 'api/sonarr/command');
