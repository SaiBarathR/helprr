import { NextRequest, NextResponse } from 'next/server';
import { requireUserCapability } from '@/lib/auth';
import { withApiLogging } from '@/lib/api-logger';
import { recordSettingsUpdated } from '@/lib/security-audit';
import { prisma } from '@/lib/db';
import { isToolVersion, saveYoutubePin, youtubePin } from '@/lib/archive/tool-pins';
import { getTwitchSettings } from '@/lib/twitch/settings';
import { getYoutubeSettings } from '@/lib/youtube/settings';

const MIN_POLL_SECS = 300;
const MAX_POLL_SECS = 86_400;

// Named one by one: the settings row also holds the spare account, which never leaves.
async function publicSettings() {
  // The pin is stored beside Twitch's, on the row for the worker both share.
  const [{ autoDownloadEnabled, pollVideosSecs }, { pinnedTools }] = await Promise.all([getYoutubeSettings(), getTwitchSettings()]);
  return { autoDownloadEnabled, pollVideosSecs, pinnedYtdlp: youtubePin(pinnedTools) };
}

async function getHandler(): Promise<NextResponse> {
  const auth = await requireUserCapability('youtube.manage');
  if (!auth.ok) return auth.response;
  return NextResponse.json(await publicSettings());
}

async function putHandler(request: NextRequest): Promise<NextResponse> {
  const auth = await requireUserCapability('youtube.manage');
  if (!auth.ok) return auth.response;

  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
  const { autoDownloadEnabled, pollVideosSecs, pinnedYtdlp } = body;
  const validPoll = typeof pollVideosSecs === 'number' && Number.isInteger(pollVideosSecs)
    && pollVideosSecs >= MIN_POLL_SECS && pollVideosSecs <= MAX_POLL_SECS;
  if (pollVideosSecs !== undefined && !validPoll) {
    return NextResponse.json({ error: `Check between every ${MIN_POLL_SECS / 60} minutes and once a day` }, { status: 400 });
  }
  const pinGiven = pinnedYtdlp === null || isToolVersion(pinnedYtdlp);
  if (pinnedYtdlp !== undefined && !pinGiven) return NextResponse.json({ error: 'Invalid yt-dlp version' }, { status: 400 });

  await Promise.all([getYoutubeSettings(), getTwitchSettings()]);
  const data = {
    ...(typeof autoDownloadEnabled === 'boolean' ? { autoDownloadEnabled } : {}),
    ...(validPoll ? { pollVideosSecs } : {}),
  };
  await prisma.$transaction(async (tx) => {
    await tx.youtubeSettings.update({ where: { id: 'singleton' }, data });
    if (pinGiven) await saveYoutubePin(tx, pinnedYtdlp);
  });
  await recordSettingsUpdated(request, auth.user, 'YouTube settings', [...Object.keys(data), ...(pinGiven ? ['pinnedYtdlp'] : [])]);
  return NextResponse.json(await publicSettings());
}

export const GET = withApiLogging(getHandler, 'api/youtube/settings');
export const PUT = withApiLogging(putHandler, 'api/youtube/settings');
