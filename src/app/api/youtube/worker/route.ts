import { NextResponse } from 'next/server';
import { requireUserCapability } from '@/lib/auth';
import { withApiLogging } from '@/lib/api-logger';
import { prisma } from '@/lib/db';
import { inReencodeWindow } from '@/lib/archive/reencode-window';

const ONLINE_WITHIN_MS = 45_000;

async function getHandler(): Promise<NextResponse> {
  const auth = await requireUserCapability('youtube.view');
  if (!auth.ok) return auth.response;

  const [heartbeat, settings, youtube] = await Promise.all([
    prisma.archiveWorkerHeartbeat.findFirst({ orderBy: { lastSeenAt: 'desc' } }),
    prisma.archiveSettings.findUnique({
      where: { id: 'singleton' },
      select: { toolLatest: true, toolsPausedAt: true, toolUpdateRequestedAt: true, reencodeEnabled: true, reencodeWindowStart: true, reencodeWindowEnd: true },
    }),
    prisma.youtubeSettings.findUnique({ where: { id: 'singleton' }, select: { toolsPausedAt: true } }),
  ]);
  if (!heartbeat) return NextResponse.json({ online: false, seen: false });
  const tools = heartbeat.tools as { ytdlpYoutube?: string | null; ytdlpYoutubeFailed?: string | null } | null;
  const disk = (heartbeat.roots as { YOUTUBE?: { freeBytes?: number | null; totalBytes?: number | null } } | null)?.YOUTUBE;
  return NextResponse.json({
    online: Date.now() - heartbeat.lastSeenAt.getTime() < ONLINE_WITHIN_MS,
    seen: true,
    lastSeenAt: heartbeat.lastSeenAt,
    version: heartbeat.version,
    // The page shows one yt-dlp, and on this platform that is YouTube's own.
    tools: { ytdlp: tools?.ytdlpYoutube ?? null, ytdlpFailed: tools?.ytdlpYoutubeFailed ?? null },
    /** The version the worker last tried and could not install. */
    toolFailed: tools?.ytdlpYoutubeFailed ?? null,
    toolLatest: { ytdlp: (settings?.toolLatest as { ytdlp?: string } | null)?.ytdlp },
    toolsPaused: Boolean(youtube?.toolsPausedAt),
    toolUpdatePending: Boolean(settings?.toolUpdateRequestedAt),
    gpuAvailable: heartbeat.gpuAvailable,
    reencodeWindow: settings?.reencodeEnabled
      ? { open: inReencodeWindow(new Date(), settings.reencodeWindowStart, settings.reencodeWindowEnd), start: settings.reencodeWindowStart }
      : null,
    // The YouTube folder can be on another disk from the Twitch one.
    diskFreeBytes: disk?.freeBytes ?? null,
    diskTotalBytes: disk?.totalBytes ?? null,
    lanes: heartbeat.lanes,
  });
}

export const GET = withApiLogging(getHandler, 'api/youtube/worker');
