import { NextRequest, NextResponse } from 'next/server';
import { getRadarrClient } from '@/lib/service-helpers';
import { requireUserCapability } from '@/lib/auth';
import { diffMovieEdit, editedPathError, memberLibraryEdit, type LibraryEditCaps, type LibraryEditDiff } from '@/lib/library-edit-guard';
import { resolveConnection } from '@/lib/arr-instances';
import { can, type PermissionUser } from '@/lib/permissions';
import type { Capability } from '@/lib/capabilities';
import { invalidateTaggedLibrary } from '@/lib/cache/tagged-library';
import { withApiLogging } from '@/lib/api-logger';
import { upstreamErrorResponse } from '@/lib/api-error';
import { runWithOperationAudit } from '@/lib/file-audit';
import { folderNameError, lastPathSegment, parentPath } from '@/lib/paths';

function parsePositiveId(id: string): { value: number } | { error: NextResponse } {
  const parsed = Number(id);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    return { error: NextResponse.json({ error: 'Invalid movie id' }, { status: 400 }) };
  }
  return { value: parsed };
}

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
): Promise<NextResponse> {
  const auth = await requireUserCapability('movies.view');
  if (!auth.ok) return auth.response;

  try {
    const { id } = await params;
    const parsed = parsePositiveId(id);
    if ('error' in parsed) return parsed.error;
    const { id: instanceId } = await resolveConnection('RADARR', request.nextUrl.searchParams.get('instanceId'));
    const client = await getRadarrClient(instanceId);
    const movie = await client.getMovieById(parsed.value);
    // Named so a page opened without an instance acts on the one that answered it, also
    // after the default changed: ids are only unique within an instance.
    return NextResponse.json({ ...movie, instanceId });
  } catch (error) {
    return upstreamErrorResponse(error, 'Failed to fetch movie');
  }
}

async function putHandler(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const auth = await requireUserCapability('movies.view');
  if (!auth.ok) return auth.response;

  try {
    const { id } = await params;
    const parsed = parsePositiveId(id);
    if ('error' in parsed) return parsed.error;
    const pathId = parsed.value;
    const body = await request.json();
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json({ error: 'Invalid body' }, { status: 400 });
    }
    if ('id' in body && Number(body.id) !== pathId) {
      return NextResponse.json(
        { error: 'Path id and body id must match' },
        { status: 400 }
      );
    }
    // Forward the validated path id, never the body's own spelling of it.
    let update = { ...body, id: pathId, instanceId: undefined };
    const moveFiles = new URL(request.url).searchParams.get('moveFiles') === 'true';
    // A page opened without an instance sends back the one GET named.
    const { id: instanceId } = await resolveConnection('RADARR', request.nextUrl.searchParams.get('instanceId') ?? (typeof body.instanceId === 'string' ? body.instanceId : null));
    const client = await getRadarrClient(instanceId);

    // Admins edit freely; only members are diffed against the live movie and 403'd
    // for changing monitoring / tags / root folder without the matching capability.
    // Skipping the fetch for admins avoids an extra upstream round-trip and keeps a
    // transient detail-fetch error from failing an otherwise-valid admin edit.
    // A file move counts as a root-folder change whatever the body's path says.
    let pathChanges = moveFiles;
    let current: Awaited<ReturnType<typeof client.getMovieById>> | null = null;
    if (auth.user.role !== 'admin') {
      current = await client.getMovieById(pathId);
      const diff = diffMovieEdit(current, update);
      pathChanges ||= diff.path;
      const guardError = guardResolvedLibraryEdit(auth.user, { ...diff, path: diff.path || moveFiles }, {
        tags: 'movies.editTags',
        path: 'movies.changePath',
        monitoring: 'movies.editMonitoring',
      });
      if (guardError) return guardError;
      update = { ...memberLibraryEdit(current, body), id: pathId };
    } else if (moveFiles) {
      // Only names the move in its audit row, so a failed read must not fail the edit.
      current = await client.getMovieById(pathId).catch(() => null);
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
      current ??= await client.getMovieById(pathId);
      pathChanges = current.path !== newPath;
    }
    if (pathChanges) {
      const pathError = editedPathError(newPath, await client.getRootFolders(), current?.path);
      if (pathError) return NextResponse.json({ error: pathError }, { status: 400 });
    }

    const save = () => client.updateMovie(update, moveFiles);
    // Moving files rewrites the movie's folder on disk, so it goes through the
    // operation audit like the bulk editor's root-folder change.
    const result = moveFiles
      ? await runWithOperationAudit({
          user: auth.user,
          service: 'RADARR',
          instanceId,
          operation: 'MOVE_MEDIA',
          targetType: 'movie',
          targetId: pathId,
          targetTitle: current?.title ?? `Movie #${pathId}`,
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
    await invalidateTaggedLibrary('radarr', instanceId);
    return NextResponse.json({ ...result, instanceId });
  } catch (error) {
    return upstreamErrorResponse(error, 'Failed to update movie');
  }
}

async function deleteHandler(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const auth = await requireUserCapability('movies.delete');
  if (!auth.ok) return auth.response;

  try {
    const { id } = await params;
    const parsed = parsePositiveId(id);
    if ('error' in parsed) return parsed.error;
    const { searchParams } = new URL(request.url);
    const deleteFiles = searchParams.get('deleteFiles') === 'true';
    const addImportListExclusion = searchParams.get('addImportListExclusion') === 'true';
    const instanceId = request.nextUrl.searchParams.get('instanceId') ?? undefined;
    const client = await getRadarrClient(instanceId);
    const movie = await client.getMovieById(parsed.value).catch(() => null);
    await runWithOperationAudit({
      user: auth.user,
      service: 'RADARR',
      instanceId,
      operation: 'DELETE_MEDIA',
      targetType: 'movie',
      targetId: parsed.value,
      targetTitle: movie?.title ?? `Movie #${parsed.value}`,
      itemCount: 1,
      filesDeleted: deleteFiles,
      details: { targetIds: [parsed.value], deleteFiles, addImportListExclusion },
    }, () => client.deleteMovie(parsed.value, deleteFiles, addImportListExclusion));
    await invalidateTaggedLibrary('radarr', instanceId);
    return NextResponse.json({ success: true });
  } catch (error) {
    return upstreamErrorResponse(error, 'Failed to delete movie');
  }
}

export const GET = withApiLogging(getHandler, 'api/radarr/[id]');
export const PUT = withApiLogging(putHandler, 'api/radarr/[id]');
export const DELETE = withApiLogging(deleteHandler, 'api/radarr/[id]');
