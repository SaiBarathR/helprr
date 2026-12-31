import { NextRequest, NextResponse } from 'next/server';
import { requireUserCapability } from '@/lib/auth';
import { withApiLogging } from '@/lib/api-logger';
import { recordSettingsUpdated } from '@/lib/security-audit';
import { prisma } from '@/lib/db';
import { isTwitchPin, saveTwitchPins, twitchPins } from '@/lib/archive/tool-pins';
import { getTwitchSettings } from '@/lib/twitch/settings';
import { TWITCH } from '@/lib/twitch/platform';

const HH_MM = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

// Whatever this returns is safe for the browser: the browser token is never in it.
async function publicSettings() {
  const { browserAuthToken, pinnedTools, ...rest } = await getTwitchSettings();
  const waiting = await prisma.archiveJob.findMany({
    where: { platform: TWITCH, kind: 'REENCODE', state: { in: ['QUEUED', 'RETRY_WAIT'] } },
    select: { mediaFile: { select: { sizeBytes: true } } },
  });
  return {
    ...rest,
    pinnedTools: twitchPins(pinnedTools),
    hasBrowserAuthToken: Boolean(browserAuthToken),
    reencodeWaiting: waiting.length,
    reencodeWaitingBytes: waiting.reduce((total, job) => total + Number(job.mediaFile?.sizeBytes ?? 0), 0),
  };
}

async function getHandler(): Promise<NextResponse> {
  const auth = await requireUserCapability('twitch.manage');
  if (!auth.ok) return auth.response;
  return NextResponse.json(await publicSettings());
}

function intInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

async function putHandler(request: NextRequest): Promise<NextResponse> {
  const auth = await requireUserCapability('twitch.manage');
  if (!auth.ok) return auth.response;

  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });

  const data: Record<string, unknown> = {};
  const bad = (field: string) => NextResponse.json({ error: `Invalid ${field}` }, { status: 400 });

  for (const field of ['autoDownloadEnabled', 'reencodeEnabled'] as const) {
    if (body[field] === undefined) continue;
    if (typeof body[field] !== 'boolean') return bad(field);
    data[field] = body[field];
  }
  const ranges = {
    maxConcurrentDownloads: [1, 6],
    minFreeGb: [1, 10_000],
    reencodeGlobalQuality: [1, 51],
    keepOriginalDays: [0, 365],
  } as const;
  for (const [field, [min, max]] of Object.entries(ranges)) {
    if (body[field] === undefined) continue;
    if (!intInRange(body[field], min, max)) return bad(field);
    data[field] = body[field];
  }
  for (const field of ['reencodeWindowStart', 'reencodeWindowEnd'] as const) {
    if (body[field] === undefined) continue;
    if (typeof body[field] !== 'string' || !HH_MM.test(body[field])) return bad(field);
    data[field] = body[field];
  }

  const pins = body.pinnedTools as Record<string, unknown> | null | undefined;
  if (pins !== undefined && (!pins || typeof pins !== 'object' || Array.isArray(pins) || !Object.entries(pins).every(isTwitchPin))) return bad('pinnedTools');

  await getTwitchSettings();
  await prisma.$transaction(async (tx) => {
    await tx.archiveSettings.update({ where: { id: 'singleton' }, data });
    if (pins) await saveTwitchPins(tx, pins);
  });
  await recordSettingsUpdated(request, auth.user, 'Twitch settings', [...Object.keys(data), ...(pins ? ['pinnedTools'] : [])]);
  return NextResponse.json(await publicSettings());
}

export const GET = withApiLogging(getHandler, 'api/twitch/settings');
export const PUT = withApiLogging(putHandler, 'api/twitch/settings');
