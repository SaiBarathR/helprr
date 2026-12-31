import { NextRequest, NextResponse } from 'next/server';
import { getJellyfinPlaybackContext } from '@/lib/service-helpers';
import { requireUserCapability } from '@/lib/auth';
import { withApiLogging } from '@/lib/api-logger';
import { jellyfinConnectGateResponse, upstreamErrorResponse } from '@/lib/api-error';
import { buildHelprrStreamInfo } from '@/lib/jellyfin-playback/stream-info';
import { openStream } from '@/lib/jellyfin-playback/open-stream';
import { itemAccess } from '@/lib/jellyfin-playback/item-access';
import { remoteBitrateCap } from '@/lib/jellyfin-playback/remote-limit';
import { getClientIp } from '@/lib/login-rate-limit';
import { bindLiveStream, bindPlaySession, liveStreamBelongsTo, noteLiveStreamOpened } from '@/lib/jellyfin-playback/live-stream-binding';
import type { JellyfinDeviceProfile, PlaybackInfoRequest } from '@/types/jellyfin-streaming';

const ITEM_ID_RE = /^[a-f0-9-]+$/i;

function isDeviceProfile(value: unknown): value is JellyfinDeviceProfile {
  if (!value || typeof value !== 'object') return false;
  const profile = value as JellyfinDeviceProfile;
  return Array.isArray(profile.DirectPlayProfiles)
    && Array.isArray(profile.TranscodingProfiles)
    && Array.isArray(profile.SubtitleProfiles);
}

// Jellyfin's PlaybackErrorCode, said for the viewer: the player shows this text.
const PLAYBACK_ERRORS: Record<string, string> = {
  NotAllowed: 'Jellyfin does not let your account play this title.',
  NoCompatibleStream: 'This device cannot play this title as it is, and Jellyfin cannot convert it for your account.',
  RateLimitExceeded: 'Your account is already playing on as many devices as Jellyfin allows.',
};

async function postHandler(request: NextRequest): Promise<NextResponse> {
  const auth = await requireUserCapability('jellyfin.view');
  if (!auth.ok) return auth.response;

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const itemId = typeof body.itemId === 'string' ? body.itemId : '';
  const deviceId = typeof body.deviceId === 'string' ? body.deviceId : '';
  if (!ITEM_ID_RE.test(itemId) || !deviceId || deviceId.length > 128) {
    return NextResponse.json({ error: 'itemId and deviceId are required' }, { status: 400 });
  }
  if (!isDeviceProfile(body.deviceProfile)) {
    return NextResponse.json({ error: 'deviceProfile is required' }, { status: 400 });
  }

  const startTimeTicks = typeof body.startTimeTicks === 'number' ? Math.max(0, body.startTimeTicks) : 0;
  const requestedBitrate = typeof body.maxStreamingBitrate === 'number' && body.maxStreamingBitrate > 0
    ? Math.min(body.maxStreamingBitrate, 120_000_000)
    : undefined;

  const playbackRequest: PlaybackInfoRequest = {
    itemId,
    deviceId,
    deviceName: typeof body.deviceName === 'string' ? body.deviceName.slice(0, 80) : 'Helprr',
    startTimeTicks,
    maxStreamingBitrate: requestedBitrate,
    audioStreamIndex: typeof body.audioStreamIndex === 'number' ? body.audioStreamIndex : body.audioStreamIndex === null ? null : undefined,
    subtitleStreamIndex: typeof body.subtitleStreamIndex === 'number' ? body.subtitleStreamIndex : body.subtitleStreamIndex === null ? null : undefined,
    mediaSourceId: typeof body.mediaSourceId === 'string' ? body.mediaSourceId : undefined,
    liveStreamId: typeof body.liveStreamId === 'string' ? body.liveStreamId : undefined,
    enableDirectPlay: typeof body.enableDirectPlay === 'boolean' ? body.enableDirectPlay : undefined,
    enableDirectStream: typeof body.enableDirectStream === 'boolean' ? body.enableDirectStream : undefined,
    isPlayback: true,
    deviceProfile: body.deviceProfile,
    alwaysBurnInSubtitleWhenTranscoding: body.alwaysBurnInSubtitleWhenTranscoding === true,
  };

  try {
    const { client, jellyfinUserId, connectionFingerprint } = await getJellyfinPlaybackContext(auth.user);
    // Jellyfin's Internet streaming limits, which it cannot apply itself
    // through Helprr (see remoteBitrateCap): a remote viewer's request, a
    // picked quality included, is capped here. Read beside the media proxy's
    // gate (and cache), which is checked before PlaybackInfo so a refused item,
    // such as a channel for an account without Live TV, opens no stream. That
    // check throws if Jellyfin cannot be asked, which the catch reports as a
    // failure to start, not as a missing item; the cap never throws.
    const [remoteCap, allowed] = await Promise.all([
      remoteBitrateCap(client, connectionFingerprint, jellyfinUserId, getClientIp(request)),
      itemAccess(auth.user, itemId),
    ]);
    if (!allowed) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 });
    }
    const maxStreamingBitrate = remoteCap ? Math.min(requestedBitrate ?? remoteCap, remoteCap) : requestedBitrate;
    playbackRequest.maxStreamingBitrate = maxStreamingBitrate;
    if (maxStreamingBitrate) {
      playbackRequest.deviceProfile = { ...playbackRequest.deviceProfile, MaxStreamingBitrate: maxStreamingBitrate, MaxStaticBitrate: maxStreamingBitrate };
    }
    if (playbackRequest.liveStreamId && !(await liveStreamBelongsTo(auth.user.id, playbackRequest.liveStreamId, itemId))) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 });
    }
    const [itemResult, opened] = await Promise.allSettled([
      client.getItem(itemId),
      openStream(client, playbackRequest),
    ]);
    if (opened.status === 'rejected') throw opened.reason;
    const { playback, discard } = opened.value;
    // The viewer left while the channel was opening: nobody is there to close it.
    if (itemResult.status === 'rejected' || request.signal.aborted) {
      await discard();
      if (itemResult.status === 'rejected') throw itemResult.reason;
      return NextResponse.json({ error: 'Failed to start playback' }, { status: 499 });
    }
    const item = itemResult.value;
    const stream = buildHelprrStreamInfo({
      item,
      playback,
      mediaSourceId: playbackRequest.mediaSourceId,
      startTimeTicks,
    });
    if ('error' in stream) {
      await discard();
      return NextResponse.json({ error: PLAYBACK_ERRORS[stream.error] ?? 'Jellyfin cannot play this title right now.' }, { status: 409 });
    }
    if (stream.liveStreamId) {
      await bindLiveStream(auth.user.id, stream.liveStreamId, itemId);
      await noteLiveStreamOpened(auth.user.id, stream.playSessionId, stream.liveStreamId);
    }
    if (stream.playSessionId) await bindPlaySession(auth.user.id, stream.playSessionId, itemId);
    // The player shows the ceiling it plays under.
    return NextResponse.json(remoteCap ? { ...stream, bitrateCap: remoteCap } : stream);
  } catch (error) {
    const gate = await jellyfinConnectGateResponse(auth.user, error);
    if (gate) return gate;
    return upstreamErrorResponse(error, 'Failed to start playback');
  }
}

export const POST = withApiLogging(postHandler, 'api/jellyfin/stream/info');
