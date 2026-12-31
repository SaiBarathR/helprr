import { NextRequest, NextResponse } from 'next/server';
import { getJellyfinClientForUser, JellyfinNotLinkedError } from '@/lib/service-helpers';
import { requireUserCapability } from '@/lib/auth';
import { withApiLogging } from '@/lib/api-logger';
import { upstreamErrorResponse } from '@/lib/api-error';
import { liveTvAccess } from '@/lib/jellyfin-playback/item-access';
import type { LiveTvResponse } from '@/types/jellyfin-streaming';
import type { JellyfinItem } from '@/types/jellyfin';

// Jellyfin's limit counts all channels together, so the guide is asked for by
// time. Soonest first: past the limit only the latest shows are missing.
const GUIDE_HOURS = 6;
const GUIDE_LIMIT = 6000;
/** What is on and what follows, with some to spare until the page asks again. */
const SHOWS_PER_CHANNEL = 4;

function firstPerChannel(programs: JellyfinItem[]): JellyfinItem[] {
  const counts = new Map<string, number>();
  return programs.flatMap(({ Id, Name, Type, ChannelId, StartDate, EndDate }) => {
    const count = counts.get(ChannelId ?? '') ?? 0;
    if (!ChannelId || count >= SHOWS_PER_CHANNEL) return [];
    counts.set(ChannelId, count + 1);
    return [{ Id, Name, Type, ChannelId, StartDate, EndDate }];
  });
}

async function getHandler(request: NextRequest): Promise<NextResponse> {
  const auth = await requireUserCapability('jellyfin.view');
  if (!auth.ok) return auth.response;

  try {
    const { searchParams } = new URL(request.url);
    const channelIds = searchParams.get('channelIds') ?? undefined;
    const client = await getJellyfinClientForUser(auth.user);
    if (!(await liveTvAccess(auth.user))) {
      return NextResponse.json({ linked: true, liveTvAccess: false, channels: [], programs: [], recordings: [] } satisfies LiveTvResponse);
    }
    const [channels, programs, recordings] = await Promise.all([
      client.getLiveTvChannels({ limit: 400 }),
      client.getLiveTvPrograms({
        HasAired: false,
        MaxStartDate: new Date(Date.now() + GUIDE_HOURS * 3_600_000).toISOString(),
        SortBy: 'StartDate',
        Limit: GUIDE_LIMIT,
        EnableImages: false,
        EnableUserData: false,
        EnableTotalRecordCount: false,
        ...(channelIds ? { ChannelIds: channelIds } : {}),
      }).catch(() => ({ Items: [] })),
      client.getLiveTvRecordings(40).catch(() => ({ Items: [] })),
    ]);
    return NextResponse.json({
      linked: true,
      channels: channels.Items ?? [],
      programs: firstPerChannel(programs.Items ?? []),
      recordings: recordings.Items ?? [],
    } satisfies LiveTvResponse);
  } catch (error) {
    if (error instanceof JellyfinNotLinkedError) {
      return NextResponse.json({ linked: false, channels: [], programs: [], recordings: [] } satisfies LiveTvResponse);
    }
    return upstreamErrorResponse(error, 'Failed to load Live TV');
  }
}

export const GET = withApiLogging(getHandler, 'api/jellyfin/catalog/live');
