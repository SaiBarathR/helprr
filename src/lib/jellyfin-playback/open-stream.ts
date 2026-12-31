import type { JellyfinClient } from '@/lib/jellyfin-client';
import type { PlaybackInfoRequest, PlaybackInfoResponse } from '@/types/jellyfin-streaming';

/** How long the viewer waits for an answer. */
const ANSWER_MS = 30_000;
/** How long the request stays open behind that, to learn what it opened. */
const OPENING_MS = 5 * 60_000;

type Client = Pick<JellyfinClient, 'getPlaybackInfo' | 'closeLiveStream'>;

/**
 * Ask Jellyfin how to play an item, and never lose a channel it opens for us.
 *
 * For Live TV the call also opens a tuner, and Jellyfin goes on opening it after
 * the caller has hung up: channels are opened one at a time, so one that sends
 * nothing holds the next for over a minute. An answer nobody is waiting for any
 * more would leave that tuner busy until Jellyfin restarts, so the call is kept
 * open past the viewer's wait and whatever it opened is handed back.
 */
export async function openStream(client: Client, request: PlaybackInfoRequest): Promise<{
  playback: PlaybackInfoResponse;
  /** Hand back the channel this opened, when the player will never hear of it. */
  discard: () => Promise<void>;
}> {
  const opening = client.getPlaybackInfo(request, OPENING_MS);
  const discard = () => opening.then(async (playback) => {
    await Promise.all((playback.MediaSources ?? []).map(async ({ LiveStreamId: id }) => {
      if (id && id !== request.liveStreamId) await client.closeLiveStream(id, request.deviceId, request.deviceName);
    }));
  }).catch(() => undefined);

  let timer: NodeJS.Timeout | undefined;
  try {
    const playback = await Promise.race([
      opening,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Jellyfin did not answer in time')), ANSWER_MS);
      }),
    ]);
    return { playback, discard };
  } catch (error) {
    void discard();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
