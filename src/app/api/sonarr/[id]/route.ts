import { NextRequest, NextResponse } from 'next/server';
import { getSonarrClient } from '@/lib/service-helpers';
import { requireUserCapability } from '@/lib/auth';
import { diffSeriesEdit, editedPathError, memberLibraryEdit, type LibraryEditCaps, type LibraryEditDiff } from '@/lib/library-edit-guard';
import { resolveConnection } from '@/lib/arr-instances';
import { can, type PermissionUser } from '@/lib/permissions';
import type { Capability } from '@/lib/capabilities';
import { invalidateTaggedLibrary } from '@/lib/cache/tagged-library';
import { withApiLogging } from '@/lib/api-logger';
import { upstreamErrorResponse } from '@/lib/api-error';
import { runWithOperationAudit } from '@/lib/file-audit';
import { folderNameError, lastPathSegment, parentPath } from '@/lib/paths';

function guardResolvedLibraryEdit(
  user: PermissionUser,
  diff: LibraryEditDiff,
  caps: LibraryEditCaps
): NextResponse | null {
  if (!diff.tags && !diff.path && !diff.monitoring && !diff.other) return null;
  if (user.role === 'admin') return null;

  if (diff.other) {
    return NextResponse.json(
      { error: 'Forbidden: only an admin can change these fields' },
      { status: 403 }
    );
  }

  const missing: Capability[] = [];
  if (diff.tags && !can(user, caps.tags)) missing.push(caps.tags);
  if (diff.path && !can(user, caps.path)) missing.push(caps.path);
  if (diff.monitoring && !can(user, caps.monitoring)) missing.push(caps.monitoring);

  if (missing.length > 0) {
    return NextResponse.json(
      { error: `Forbidden: you cannot change ${missing.join(', ')}` },
      { status: 403 }
    );
  }
  return null;
}

async function getHandler(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireUserCapability('series.view');
  if (!auth.ok) return auth.response;

  try {
    const { id } = await params;
    const seriesId = Number(id);
    if (!Number.isInteger(seriesId) || seriesId <= 0) {
      return NextResponse.json({ error: 'Invalid series id' }, { status: 400 });
    }
    const { id: instanceId } = await resolveConnection('SONARR', request.nextUrl.searchParams.get('instanceId'));
    const client = await getSonarrClient(instanceId);
    const series = await client.getSeriesById(seriesId);
    // Named so a page opened without an instance acts on the one that answered it, also
    // after the default changed: ids are only unique within an instance.
    return NextResponse.json({ ...series, instanceId });
  } catch (error) {
    return upstreamErrorResponse(error, 'Failed to fetch series');
  }
}

async function putHandler(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireUserCapability('series.view');
  if (!auth.ok) return auth.response;

  try {
    const { id } = await params;
    const pathId = Number(id);
    if (!Number.isInteger(pathId) || pathId <= 0) {
      return NextResponse.json({ error: 'Invalid series id' }, { status: 400 });
    }
    const body = await request.json();
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json({ error: 'Invalid body' }, { status: 400 });
    }
    if ('id' in body && Number((body as { id?: unknown }).id) !== pathId) {
      return NextResponse.json({ error: 'Path id and body id must match' }, { status: 400 });
    }
    // Forward the validated path id, never the body's own spelling of it.
    let update = { ...body, id: pathId, instanceId: undefined };
    const moveFiles = new URL(request.url).searchParams.get('moveFiles') === 'true';
    // A page opened without an instance sends back the one GET named.
    const { id: instanceId } = await resolveConnection('SONARR', request.nextUrl.searchParams.get('instanceId') ?? (typeof body.instanceId === 'string' ? body.instanceId : null));
    const client = await getSonarrClient(instanceId);

    // Admins edit freely; only members are diffed against the live series and 403'd
    // for changing monitoring / tags / root folder without the matching capability.
    // Skipping the fetch for admins avoids an extra upstream round-trip and keeps a
    // transient detail-fetch error from failing an otherwise-valid admin edit.
    // A file move counts as a root-folder change whatever the body's path says.
    let pathChanges = moveFiles;
    let current: Awaited<ReturnType<typeof client.getSeriesById>> | null = null;
    if (auth.user.role !== 'admin') {
      current = await client.getSeriesById(pathId);
      const diff = diffSeriesEdit(current, update);
      pathChanges ||= diff.path;
      const guardError = guardResolvedLibraryEdit(auth.user, { ...diff, path: diff.path || moveFiles }, {
        tags: 'series.editTags',
        path: 'series.changePath',
        monitoring: 'series.editMonitoring',
      });
      if (guardError) return guardError;
      update = { ...memberLibraryEdit(current, body), id: pathId };
    } else if (moveFiles) {
      // Only names the move in its audit row, so a failed read must not fail the edit.
      current = await client.getSeriesById(pathId).catch(() => null);
    }

    // A new path goes only into one of this instance's root folders, as the Edit page
    // offers and the bulk editor checks, never anywhere else the *arr can write, and
    // under a folder name the Edit page allows.
    const newPath = typeof body.path === 'string' ? body.path : null;
    // An admin's edit with Move Files off is not diffed above. Only its folder name is
    // checked, here: a new name the Edit page refuses (".." would point the *arr at the
    // root folder's parent) is caught, with a read only for such a name. Where else an
    // admin points the path stays theirs to choose, as before.
    if (!pathChanges && newPath && folderNameError(lastPathSegment(newPath), parentPath(newPath))) {
      current ??= await client.getSeriesById(pathId);
      pathChanges = current.path !== newPath;
    }
    if (pathChanges) {
      const pathError = editedPathError(newPath, await client.getRootFolders(), current?.path);
      if (pathError) return NextResponse.json({ error: pathError }, { status: 400 });
    }

    const save = () => client.updateSeries(update, moveFiles);
    // Moving files rewrites the series' folder on disk, so it goes through the
    // operation audit like the bulk editor's root-folder change.
    const result = moveFiles
      ? await runWithOperationAudit({
          user: auth.user,
          service: 'SONARR',
          instanceId,
          operation: 'MOVE_MEDIA',
          targetType: 'series',
          targetId: pathId,
          targetTitle: current?.title ?? `Series #${pathId}`,
          itemCount: 1,
          details: {
            targetIds: [pathId],
            fromPath: current?.path ?? null,
            path: newPath,
            rootFolderPath: newPath ? parentPath(newPath) : null,
            moveFiles: true,
          },
        }, save)
      : await save();
    await invalidateTaggedLibrary('sonarr', instanceId);
    return NextResponse.json({ ...result, instanceId });
  } catch (error) {
    return upstreamErrorResponse(error, 'Failed to update series');
  }
}

async function deleteHandler(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireUserCapability('series.delete');
  if (!auth.ok) return auth.response;

  try {
    const { id } = await params;
    const seriesId = Number(id);
    if (!Number.isInteger(seriesId) || seriesId <= 0) {
      return NextResponse.json({ error: 'Invalid series id' }, { status: 400 });
    }
    const { searchParams } = new URL(request.url);
    const deleteFiles = searchParams.get('deleteFiles') === 'true';
    const addImportListExclusion = searchParams.get('addImportListExclusion') === 'true';
    const instanceId = request.nextUrl.searchParams.get('instanceId') ?? undefined;
    const client = await getSonarrClient(instanceId);
    const series = await client.getSeriesById(seriesId).catch(() => null);
    await runWithOperationAudit({
      user: auth.user,
      service: 'SONARR',
      instanceId,
      operation: 'DELETE_MEDIA',
      targetType: 'series',
      targetId: seriesId,
      targetTitle: series?.title ?? `Series #${seriesId}`,
      itemCount: 1,
      filesDeleted: deleteFiles,
      details: { targetIds: [seriesId], deleteFiles, addImportListExclusion },
    }, () => client.deleteSeries(seriesId, deleteFiles, addImportListExclusion));
    await invalidateTaggedLibrary('sonarr', instanceId);
    return NextResponse.json({ success: true });
  } catch (error) {
    return upstreamErrorResponse(error, 'Failed to delete series');
  }
}

export const GET = withApiLogging(getHandler, 'api/sonarr/[id]');
export const PUT = withApiLogging(putHandler, 'api/sonarr/[id]');
export const DELETE = withApiLogging(deleteHandler, 'api/sonarr/[id]');
