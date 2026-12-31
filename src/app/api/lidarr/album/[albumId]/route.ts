import { NextRequest, NextResponse } from 'next/server';
import { getLidarrClient } from '@/lib/service-helpers';
import { resolveConnection } from '@/lib/arr-instances';
import { requireUserCapability } from '@/lib/auth';
import { withApiLogging } from '@/lib/api-logger';
import { upstreamErrorResponse } from '@/lib/api-error';
import { invalidateTaggedLibrary } from '@/lib/cache/tagged-library';
import { runWithOperationAudit } from '@/lib/file-audit';
import type { LidarrAlbum } from '@/types/lidarr';

/**
 * Lidarr stores more of an album PUT than its monitoring: the MusicBrainz id it
 * follows and its releases' ids and titles. So Lidarr's own copy is sent back,
 * with only the monitoring choices taken from the request.
 */
function withMonitoring(album: LidarrAlbum, body: Record<string, unknown>): LidarrAlbum {
  const chosen = new Map<unknown, unknown>(
    (Array.isArray(body.releases) ? body.releases : []).map((release) => [release?.id, release?.monitored]),
  );
  const flag = (value: unknown, current: boolean) => (typeof value === 'boolean' ? value : current);
  return {
    ...album,
    monitored: flag(body.monitored, album.monitored),
    anyReleaseOk: flag(body.anyReleaseOk, album.anyReleaseOk),
    releases: (album.releases ?? []).map((release) => ({ ...release, monitored: flag(chosen.get(release.id), release.monitored) })),
  };
}

async function getHandler(
  request: NextRequest,
  { params }: { params: Promise<{ albumId: string }> }
) {
  const auth = await requireUserCapability('music.view');
  if (!auth.ok) return auth.response;

  try {
    const { albumId } = await params;
    const id = Number(albumId);
    if (!Number.isInteger(id) || id <= 0) {
      return NextResponse.json({ error: 'Invalid album id' }, { status: 400 });
    }
    const { id: instanceId } = await resolveConnection('LIDARR', request.nextUrl.searchParams.get('instanceId'));
    const client = await getLidarrClient(instanceId);
    const album = await client.getAlbumById(id);
    // Named so a page opened without an instance acts on the one that answered it, also
    // after the default changed: ids are only unique within an instance.
    return NextResponse.json({ ...album, instanceId });
  } catch (error) {
    return upstreamErrorResponse(error, 'Failed to fetch album');
  }
}

async function putHandler(
  request: NextRequest,
  { params }: { params: Promise<{ albumId: string }> }
) {
  // Album PUT is used to toggle monitoring / pick the release; gate on monitoring.
  const auth = await requireUserCapability('music.editMonitoring');
  if (!auth.ok) return auth.response;

  try {
    const { albumId } = await params;
    const pathId = Number(albumId);
    if (!Number.isInteger(pathId) || pathId <= 0) {
      return NextResponse.json({ error: 'Invalid album id' }, { status: 400 });
    }
    const body = await request.json();
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json({ error: 'Invalid body' }, { status: 400 });
    }
    if ('id' in body && Number((body as { id?: unknown }).id) !== pathId) {
      return NextResponse.json({ error: 'Path id and body id must match' }, { status: 400 });
    }
    // A page opened without an instance sends back the one GET named.
    const { id: instanceId } = await resolveConnection('LIDARR', request.nextUrl.searchParams.get('instanceId') ?? (typeof body.instanceId === 'string' ? body.instanceId : null));
    const client = await getLidarrClient(instanceId);
    const result = await client.updateAlbum(withMonitoring(await client.getAlbumById(pathId), body));
    return NextResponse.json({ ...result, instanceId });
  } catch (error) {
    return upstreamErrorResponse(error, 'Failed to update album');
  }
}

async function deleteHandler(
  request: NextRequest,
  { params }: { params: Promise<{ albumId: string }> }
) {
  const auth = await requireUserCapability('music.delete');
  if (!auth.ok) return auth.response;

  try {
    const { albumId } = await params;
    const id = Number(albumId);
    if (!Number.isInteger(id) || id <= 0) {
      return NextResponse.json({ error: 'Invalid album id' }, { status: 400 });
    }
    const deleteFiles = request.nextUrl.searchParams.get('deleteFiles') === 'true';
    const instanceId = request.nextUrl.searchParams.get('instanceId') ?? undefined;
    const client = await getLidarrClient(instanceId);
    const album = await client.getAlbumById(id).catch(() => null);
    await runWithOperationAudit({
      user: auth.user,
      service: 'LIDARR',
      instanceId,
      operation: 'DELETE_MEDIA',
      targetType: 'album',
      targetId: id,
      targetTitle: album?.title ?? `Album #${id}`,
      itemCount: 1,
      filesDeleted: deleteFiles,
      details: { targetIds: [id], artistId: album?.artistId ?? null, deleteFiles },
    }, () => client.deleteAlbum(id, deleteFiles));
    await invalidateTaggedLibrary('lidarr', instanceId);
    return NextResponse.json({ success: true });
  } catch (error) {
    return upstreamErrorResponse(error, 'Failed to delete album');
  }
}

export const GET = withApiLogging(getHandler, 'api/lidarr/album/[albumId]');
export const PUT = withApiLogging(putHandler, 'api/lidarr/album/[albumId]');
export const DELETE = withApiLogging(deleteHandler, 'api/lidarr/album/[albumId]');
