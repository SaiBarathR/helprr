import { NextRequest, NextResponse } from 'next/server';
import { requireUserCapability } from '@/lib/auth';
import { withApiLogging } from '@/lib/api-logger';
import { prisma } from '@/lib/db';
import { can } from '@/lib/permissions';
import { activeDownloadVideoIds, enqueueDownload, isClientRequestId, type DownloadOptions } from '@/lib/archive/jobs';
import { serializeJob, JOB_SELECT } from '@/lib/archive/serialize-job';
import { CODECS, QUALITIES, SPONSORBLOCK_MODES } from '@/lib/youtube/formats';
import { parseVideoLink } from '@/lib/youtube/ids';
import { YOUTUBE } from '@/lib/youtube/platform';
import { storeVideoById } from '@/lib/youtube/playlists';
import { decideForYoutubeVideo, optionsFromPolicy, POLICY_VIDEO } from '@/lib/youtube/policy';
import { youtubeErrorResponse } from '@/lib/youtube/route-errors';

const MAX_LISTED = 200;
const DONE_LISTED = 20;
const WORKER_STALE_MS = 5 * 60_000;
const MAX_FORMAT_ID = 32;

async function getHandler(request: NextRequest): Promise<NextResponse> {
  const auth = await requireUserCapability('youtube.view');
  if (!auth.ok) return auth.response;
  if (request.nextUrl.searchParams.get('active') === '1') return NextResponse.json({ videoIds: await activeDownloadVideoIds(YOUTUBE) });

  // Apart, so a long queue cannot push the finished ones off the page.
  const [open, finished] = await Promise.all([
    prisma.archiveJob.findMany({
      where: { platform: YOUTUBE, kind: { not: 'FORMATS' }, state: { notIn: ['DONE', 'CANCELLED'] } },
      orderBy: [{ priority: 'desc' }, { createdAt: 'desc' }],
      take: MAX_LISTED,
      select: JOB_SELECT,
    }),
    prisma.archiveJob.findMany({
      where: { platform: YOUTUBE, state: 'DONE', kind: 'DOWNLOAD' },
      orderBy: { finishedAt: 'desc' },
      take: DONE_LISTED,
      select: JOB_SELECT,
    }),
  ]);
  return NextResponse.json({ jobs: [...open, ...finished].map(serializeJob) });
}

const oneOf = <T extends string>(allowed: readonly T[], value: unknown, fallback: T | string): T | string => (
  typeof value === 'string' && (allowed as readonly string[]).includes(value) ? value : fallback
);

// Only fixed choices reach the worker, which builds its yt-dlp arguments from them.
function readOptions(value: unknown, defaults: DownloadOptions): DownloadOptions {
  const body = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  return {
    ...defaults,
    quality: oneOf(QUALITIES, body.quality, defaults.quality),
    codec: oneOf(CODECS, body.codec, defaults.codec!),
    hdr: body.hdr === true,
    ...(typeof body.formatId === 'string' ? { formatId: body.formatId.slice(0, MAX_FORMAT_ID) } : {}),
    sponsorblock: oneOf(SPONSORBLOCK_MODES, body.sponsorblock, defaults.sponsorblock!),
    keepForever: typeof body.keepForever === 'boolean' ? body.keepForever : defaults.keepForever,
    reencode: typeof body.reencode === 'boolean' ? body.reencode : defaults.reencode,
    chapters: typeof body.chapters === 'boolean' ? body.chapters : defaults.chapters,
  };
}

/** Why nothing could run this now, in words a person can act on. */
async function whyNotReady(canManage: boolean): Promise<string | null> {
  const heartbeat = await prisma.archiveWorkerHeartbeat.findFirst({
    orderBy: { lastSeenAt: 'desc' },
    select: { platforms: true, lastSeenAt: true },
  });
  // Long enough to ride out a restart, so an update does not refuse a download.
  if (!heartbeat || Date.now() - heartbeat.lastSeenAt.getTime() > WORKER_STALE_MS) return canManage ? 'The worker is offline. Start it, then try again.' : 'The worker is offline. Ask an admin to start it.';
  const ready = Array.isArray(heartbeat.platforms) && heartbeat.platforms.includes('YOUTUBE');
  if (ready) return null;
  return `The worker has no YouTube folder yet. ${canManage ? 'Finish setup in Settings → YouTube.' : 'Ask an admin to finish the setup.'}`;
}

// A pasted link may name a video Helprr has not seen. Only its id is ever used.
async function resolvePastedVideo(url: string): Promise<string | null> {
  const externalId = parseVideoLink(url);
  if (!externalId) return null;
  const known = await prisma.creatorVideo.findUnique({
    where: { platform_externalId: { platform: YOUTUBE, externalId } },
    select: { id: true },
  });
  return known?.id ?? storeVideoById(externalId);
}

async function postHandler(request: NextRequest): Promise<NextResponse> {
  const auth = await requireUserCapability('youtube.download');
  if (!auth.ok) return auth.response;

  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
  if (body.clientRequestId !== undefined && !isClientRequestId(body.clientRequestId)) {
    return NextResponse.json({ error: 'Invalid clientRequestId' }, { status: 400 });
  }
  // Queued now, it could wait forever with nothing to tell the person why.
  const notReady = await whyNotReady(can(auth.user, 'youtube.manage'));
  if (notReady) return NextResponse.json({ error: notReady }, { status: 409 });

  let videoId: string | null = null;
  const pasted = typeof body.url === 'string';
  try {
    if (typeof body.videoId === 'string') {
      const video = await prisma.creatorVideo.findUnique({ where: { id: body.videoId, platform: YOUTUBE }, select: { id: true } });
      videoId = video?.id ?? null;
    } else if (pasted) {
      videoId = await resolvePastedVideo(body.url as string);
    }
  } catch (error) {
    return youtubeErrorResponse(error);
  }
  if (!videoId) return NextResponse.json({ error: 'Video not found' }, { status: 404 });

  // A person asking skips the wait: it only exists for what a rule picks by itself.
  const video = await prisma.creatorVideo.findUniqueOrThrow({ where: { id: videoId }, select: POLICY_VIDEO });
  const { policy, trace } = await decideForYoutubeVideo(video);
  const result = await enqueueDownload({
    platform: YOUTUBE,
    videoId,
    source: pasted ? 'URL' : 'MANUAL',
    options: readOptions(body.options, optionsFromPolicy(policy)),
    trace: { ...trace, reason: 'manual' },
    actor: { id: auth.user.id, username: auth.user.username },
    clientRequestId: body.clientRequestId as string | undefined,
    startWaitingRuleJob: true,
  });
  return NextResponse.json(result, { status: result.created ? 201 : 200 });
}

export const GET = withApiLogging(getHandler, 'api/youtube/jobs');
export const POST = withApiLogging(postHandler, 'api/youtube/jobs');
