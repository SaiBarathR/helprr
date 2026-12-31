import { NextRequest, NextResponse } from 'next/server';
import type { Prisma } from '@prisma/client';
import { requireUserCapability } from '@/lib/auth';
import { withApiLogging } from '@/lib/api-logger';
import { recordSettingsUpdated } from '@/lib/security-audit';
import { prisma } from '@/lib/db';
import { cleanLayers, isLayers, layerMap, sanitizeLayer } from '@/lib/archive/policy';
import { isOutOfDate, staleSaveResponse } from '@/lib/stale-save';
import { getTwitchSettings } from '@/lib/twitch/settings';
import { TWITCH } from '@/lib/twitch/platform';

const json = (value: unknown) => value as Prisma.InputJsonValue;

async function getHandler(request: NextRequest): Promise<NextResponse> {
  const auth = await requireUserCapability('twitch.manage');
  if (!auth.ok) return auth.response;

  const streamerId = request.nextUrl.searchParams.get('streamerId');
  const settings = await getTwitchSettings();
  const stored = streamerId
    ? await prisma.creatorPolicy.findUnique({ where: { creatorId: streamerId, creator: { platform: TWITCH } } })
    : null;
  return NextResponse.json({
    defaultPolicy: sanitizeLayer(settings.defaultPolicy),
    typePolicies: layerMap(settings.typePolicies),
    streamer: stored ? { policy: sanitizeLayer(stored.policy), typePolicies: layerMap(stored.typePolicies) } : null,
  });
}

async function putHandler(request: NextRequest): Promise<NextResponse> {
  const auth = await requireUserCapability('twitch.manage');
  if (!auth.ok) return auth.response;

  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });

  const loaded = isLayers(body.loaded) ? cleanLayers(body.loaded) : body.loaded;
  if (typeof body.streamerId === 'string') {
    const streamer = await prisma.creator.findUnique({ where: { id: body.streamerId, platform: TWITCH }, select: { id: true } });
    if (!streamer) return NextResponse.json({ error: 'Streamer not found' }, { status: 404 });
    const data = { policy: json(sanitizeLayer(body.policy)), typePolicies: json(layerMap(body.typePolicies)) };
    const saved = await prisma.$transaction(async (tx) => {
      // The creator's row too: before the first save there is no policy row to lock.
      await tx.$executeRaw`SELECT 1 FROM "TwitchStreamer" WHERE "id" = ${streamer.id} FOR UPDATE`;
      await tx.$executeRaw`SELECT 1 FROM "TwitchStreamerPolicy" WHERE "streamerId" = ${streamer.id} FOR UPDATE`;
      const stored = await tx.creatorPolicy.findUnique({ where: { creatorId: streamer.id } });
      if (isOutOfDate(loaded, cleanLayers(stored))) return false;
      await tx.creatorPolicy.upsert({ where: { creatorId: streamer.id }, update: data, create: { creatorId: streamer.id, ...data } });
      return true;
    });
    if (!saved) return staleSaveResponse();
    await recordSettingsUpdated(request, auth.user, 'Twitch retention for one streamer', ['policy', 'typePolicies'], streamer.id);
  } else {
    await getTwitchSettings();
    const saved = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT 1 FROM "TwitchSettings" WHERE "id" = 'singleton' FOR UPDATE`;
      const stored = await tx.archiveSettings.findUniqueOrThrow({ where: { id: 'singleton' } });
      if (isOutOfDate(loaded, cleanLayers({ policy: stored.defaultPolicy, typePolicies: stored.typePolicies }))) return false;
      await tx.archiveSettings.update({
        where: { id: 'singleton' },
        data: { defaultPolicy: json(sanitizeLayer(body.defaultPolicy)), typePolicies: json(layerMap(body.typePolicies)) },
      });
      return true;
    });
    if (!saved) return staleSaveResponse();
    await recordSettingsUpdated(request, auth.user, 'Twitch retention', ['defaultPolicy', 'typePolicies']);
  }
  return NextResponse.json({ ok: true });
}

export const GET = withApiLogging(getHandler, 'api/twitch/policies');
export const PUT = withApiLogging(putHandler, 'api/twitch/policies');
