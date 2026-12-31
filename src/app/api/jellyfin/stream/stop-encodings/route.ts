import { NextRequest, NextResponse } from 'next/server';
import { getJellyfinPlaybackContext } from '@/lib/service-helpers';
import { liveStreamBelongsTo } from '@/lib/jellyfin-playback/live-stream-binding';
import { noteLiveStreamClosed } from '@/lib/jellyfin-playback/session-reaper';
import { requireUserCapability } from '@/lib/auth';
import { withApiLogging } from '@/lib/api-logger';
import { jellyfinConnectGateResponse, upstreamErrorResponse } from '@/lib/api-error';

async function postHandler(request: NextRequest): Promise<NextResponse> {
  const auth = await requireUserCapability('jellyfin.view');
  if (!auth.ok) return auth.response;

  let body: { playSessionId?: unknown; deviceId?: unknown; deviceName?: unknown; itemId?: unknown; liveStreamId?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const playSessionId = typeof body.playSessionId === 'string' ? body.playSessionId : '';
  const deviceId = typeof body.deviceId === 'string' ? body.deviceId : '';
  // Same bounds as the other stream routes: both device values go into the
  // Authorization header of the call to Jellyfin.
  if (!playSessionId || !deviceId || deviceId.length > 128) {
    return NextResponse.json({ error: 'playSessionId and deviceId are required' }, { status: 400 });
  }

  try {
    const { client } = await getJellyfinPlaybackContext(auth.user);
    const deviceName = typeof body.deviceName === 'string' ? body.deviceName.slice(0, 80) : 'Helprr';
    try {
      await client.stopActiveEncodings(playSessionId, deviceId, deviceName);
    } finally {
      // Ending the encoder leaves the channel's tuner open. The player names the
      // stream only when no Stopped report closes it.
      const liveStreamId = typeof body.liveStreamId === 'string' ? body.liveStreamId : '';
      const itemId = typeof body.itemId === 'string' ? body.itemId : '';
      if (liveStreamId && await liveStreamBelongsTo(auth.user.id, liveStreamId, itemId)) {
        noteLiveStreamClosed(playSessionId);
        await client.closeLiveStream(liveStreamId, deviceId, deviceName);
      }
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    const gate = await jellyfinConnectGateResponse(auth.user, error);
    if (gate) return gate;
    return upstreamErrorResponse(error, 'Failed to stop transcode');
  }
}

export const POST = withApiLogging(postHandler, 'api/jellyfin/stream/stop-encodings');
