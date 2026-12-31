import { NextRequest, NextResponse } from 'next/server';
import { requireUserCapability } from '@/lib/auth';
import { withApiLogging } from '@/lib/api-logger';
import { prisma } from '@/lib/db';
import { fileSelect, fileTimeline, requestFileDelete, serializerFor, setKeepForever, typicalSavingPercent } from '@/lib/archive/files';
import { fileCleanupStatus } from '@/lib/archive/retention';
import { YOUTUBE } from '@/lib/youtube/platform';

interface RouteContext {
  params: Promise<{ id: string }>;
}

async function getHandler(_request: NextRequest, { params }: RouteContext): Promise<NextResponse> {
  const auth = await requireUserCapability('youtube.view');
  if (!auth.ok) return auth.response;

  const { id } = await params;
  const select = fileSelect(YOUTUBE);
  const file = await prisma.archiveMediaFile.findUnique({
    where: { id, platform: YOUTUBE },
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

  const serialized = (await serializerFor(auth.user, [file], YOUTUBE))(file);
  const [cleanup, timeline, typicalSaving] = await Promise.all([
    fileCleanupStatus(file, serialized.watchedAt ?? undefined, YOUTUBE),
    fileTimeline(file.id, file.videoId, YOUTUBE),
    typicalSavingPercent(YOUTUBE),
  ]);
  return NextResponse.json({ ...serialized, cleanup, timeline, typicalSaving });
}

async function patchHandler(request: NextRequest, { params }: RouteContext): Promise<NextResponse> {
  const auth = await requireUserCapability('youtube.manage');
  if (!auth.ok) return auth.response;

  const body = await request.json().catch(() => null) as { keepForever?: unknown } | null;
  if (typeof body?.keepForever !== 'boolean') return NextResponse.json({ error: 'keepForever is required' }, { status: 400 });

  const { id } = await params;
  const result = await setKeepForever(id, body.keepForever, YOUTUBE);
  if (result === 'removing') return NextResponse.json({ error: 'This file is already being cleared' }, { status: 409 });
  if (result === 'missing') return NextResponse.json({ error: 'File not found' }, { status: 404 });
  return NextResponse.json({ ok: true });
}

async function deleteHandler(_request: NextRequest, { params }: RouteContext): Promise<NextResponse> {
  const auth = await requireUserCapability('youtube.manage');
  if (!auth.ok) return auth.response;

  const { id } = await params;
  const result = await requestFileDelete(id, auth.user, YOUTUBE);
  if (result === 'missing') return NextResponse.json({ error: 'File not found' }, { status: 404 });
  if (result === 'busy') return NextResponse.json({ error: 'Something else is working on this file' }, { status: 409 });
  return NextResponse.json({ ok: true }, { status: 202 });
}

export const GET = withApiLogging(getHandler, 'api/youtube/files/[id]');
export const PATCH = withApiLogging(patchHandler, 'api/youtube/files/[id]');
export const DELETE = withApiLogging(deleteHandler, 'api/youtube/files/[id]');
