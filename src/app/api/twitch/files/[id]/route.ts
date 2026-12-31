import { NextRequest, NextResponse } from 'next/server';
import { requireUserCapability } from '@/lib/auth';
import { withApiLogging } from '@/lib/api-logger';
import { prisma } from '@/lib/db';
import { fileSelect, fileTimeline, requestFileDelete, serializerFor, setKeepForever, typicalSavingPercent } from '@/lib/archive/files';
import { fileCleanupStatus } from '@/lib/archive/retention';
import { TWITCH } from '@/lib/twitch/platform';

interface RouteContext {
  params: Promise<{ id: string }>;
}

async function getHandler(_request: NextRequest, { params }: RouteContext): Promise<NextResponse> {
  const auth = await requireUserCapability('twitch.view');
  if (!auth.ok) return auth.response;

  const { id } = await params;
  const select = fileSelect(TWITCH);
  const file = await prisma.archiveMediaFile.findUnique({
    where: { id, platform: TWITCH },
    select: {
      ...select,
      video: {
        select: {
          ...select.video.select,
          category: true,
          creatorId: true,
          durationSeconds: true,
        },
      },
    },
  });
  if (!file) return NextResponse.json({ error: 'File not found' }, { status: 404 });

  const serialized = (await serializerFor(auth.user, [file], TWITCH))(file);
  const [cleanup, timeline, typicalSaving] = await Promise.all([
    fileCleanupStatus(file, serialized.watchedAt ?? undefined, TWITCH),
    fileTimeline(file.id, file.videoId, TWITCH),
    typicalSavingPercent(TWITCH),
  ]);
  return NextResponse.json({ ...serialized, cleanup, timeline, typicalSaving });
}

async function patchHandler(request: NextRequest, { params }: RouteContext): Promise<NextResponse> {
  const auth = await requireUserCapability('twitch.manage');
  if (!auth.ok) return auth.response;

  const body = await request.json().catch(() => null) as { keepForever?: unknown } | null;
  if (typeof body?.keepForever !== 'boolean') return NextResponse.json({ error: 'keepForever is required' }, { status: 400 });

  const { id } = await params;
  const result = await setKeepForever(id, body.keepForever, TWITCH);
  if (result === 'removing') return NextResponse.json({ error: 'This file is already being cleared' }, { status: 409 });
  if (result === 'missing') return NextResponse.json({ error: 'File not found' }, { status: 404 });
  return NextResponse.json({ ok: true });
}

async function deleteHandler(_request: NextRequest, { params }: RouteContext): Promise<NextResponse> {
  const auth = await requireUserCapability('twitch.manage');
  if (!auth.ok) return auth.response;

  const { id } = await params;
  const result = await requestFileDelete(id, auth.user, TWITCH);
  if (result === 'missing') return NextResponse.json({ error: 'File not found' }, { status: 404 });
  if (result === 'busy') return NextResponse.json({ error: 'Something else is working on this file' }, { status: 409 });
  return NextResponse.json({ ok: true }, { status: 202 });
}

export const GET = withApiLogging(getHandler, 'api/twitch/files/[id]');
export const PATCH = withApiLogging(patchHandler, 'api/twitch/files/[id]');
export const DELETE = withApiLogging(deleteHandler, 'api/twitch/files/[id]');
