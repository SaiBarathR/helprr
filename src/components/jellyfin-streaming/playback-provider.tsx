'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { JellyfinItem, JellyfinMediaStream } from '@/types/jellyfin';
import type { HelprrStreamInfo, JellyfinPlayMethod, MediaSegment } from '@/types/jellyfin-streaming';
import { effectiveBitrate, LONG_HIDDEN_MS, normalizeBitrateChoice, PlaybackBandwidthEstimate, PLAYBACK_POLICY_KEY } from '@/lib/jellyfin-playback/data-policy';
import { getDeviceProfile } from '@/lib/jellyfin-playback/device-profile';
import { getJellyfinPlaybackDeviceId, getJellyfinPlaybackDeviceName, secondsToTicks, ticksToSeconds } from '@/lib/jellyfin-playback/device';
import { canPlayHlsWithMse, canPlayNativeHls, detectBrowser } from '@/lib/jellyfin-playback/browser';
import { jellyfinPosterUrl } from '@/lib/jellyfin-playback/image';
import { useUIStore } from '@/lib/store';
import { useCan } from '@/components/permission-provider';
import { cueBottomPercent, subtitleCueLine } from '@/lib/jellyfin-playback/subtitle-appearance';
import { PAUSED_START, PlaybackFailure, playMedia } from '@/lib/jellyfin-playback/play-media';
import { holdFrame, whenFramePresented, type FrameHold } from '@/lib/jellyfin-playback/frame-hold';
import { isLiveStream } from '@/lib/jellyfin-playback/live-stream';
import { getQueryClient } from '@/lib/query-client';

export type RepeatMode = 'RepeatNone' | 'RepeatAll' | 'RepeatOne';

const REPEAT_MODE_NAMES: Record<RepeatMode, string> = { RepeatNone: 'off', RepeatAll: 'all', RepeatOne: 'one' };

/** The Repeat button's accessible name, which says the current mode. */
export function repeatLabel(mode: RepeatMode): string {
  return `Repeat: ${REPEAT_MODE_NAMES[mode]}`;
}

export interface PlayOptions {
  startTimeTicks?: number;
  audioStreamIndex?: number | null;
  subtitleStreamIndex?: number | null;
  maxStreamingBitrate?: number;
  enableDirectPlay?: boolean;
  enableDirectStream?: boolean;
  /**
   * Whether to ask for ASS/SSA as text this client will render itself.
   *
   * `false` drops both formats from the device profile, which is how Jellyfin
   * is told to burn them into the picture instead. Set only after libass has
   * actually failed here — see `assRenderBrokenRef`.
   */
  enableSsaRender?: boolean;
  shuffle?: boolean;
  /**
   * Which media source the indexes above refer to.
   *
   * Jellyfin ignores AudioStreamIndex and SubtitleStreamIndex unless
   * MediaSourceId comes with them — measured against 10.11.11: requesting
   * audio track 5 on its own still returns a transcode URL for track 1, and
   * the same request with the source id returns track 5. jellyfin-web always
   * sends it (playbackmanager.js `changeStream` passes `currentMediaSource.Id`
   * into `getPlaybackInfo`). Without it, picking another audio track or a
   * burned-in subtitle silently does nothing.
   */
  mediaSourceId?: string;
  /**
   * Attach the replacement stream paused rather than playing.
   *
   * Client-side only — never part of the PlaybackInfo request, whose fields are
   * picked out one by one above. `restartWith` sets it so a track or quality
   * change made while paused does not resume: attachMedia always plays (it has
   * to, for the element to load and seek), so the pause has to be reapplied on
   * the far side, inside this start's own `superseded` guards.
   */
  startPaused?: boolean;
}

interface PlaybackContextValue {
  queue: JellyfinItem[];
  index: number;
  item: JellyfinItem | null;
  stream: HelprrStreamInfo | null;
  status: 'idle' | 'loading' | 'playing' | 'paused' | 'error';
  error: string | null;
  /**
   * The member has no usable Jellyfin token, so nothing can be played as them.
   * The video stage swaps in the connect gate instead of an error message —
   * signing in is the fix, not retrying.
   */
  needsJellyfinConnect: boolean;
  /** Re-attempt the pending item once the member has connected. */
  retryAfterConnect: () => void;
  /** Start the current item again after a failure, from where that attempt was to start. */
  retry: () => void;
  positionSeconds: number;
  durationSeconds: number;
  volume: number;
  muted: boolean;
  playbackRate: number;
  maxBitrate: number;
  effectiveMaxBitrate: number;
  repeat: RepeatMode;
  shuffled: boolean;
  videoExpanded: boolean;
  queueOpen: boolean;
  segments: MediaSegment[];
  audioStreamIndex: number | null;
  subtitleStreamIndex: number | null;
  subtitleOffsetSeconds: number;
  playItems: (items: JellyfinItem[], startIndex?: number, options?: PlayOptions) => Promise<void>;
  playItem: (item: JellyfinItem, options?: PlayOptions) => Promise<void>;
  addToQueue: (items: JellyfinItem[]) => Promise<void>;
  playQueueIndex: (nextIndex: number) => Promise<void>;
  togglePause: () => void;
  stop: () => Promise<void>;
  seek: (seconds: number) => void;
  skip: (deltaSeconds: number) => void;
  next: () => Promise<void>;
  previous: () => Promise<void>;
  setVolume: (volume: number) => void;
  setMuted: (muted: boolean) => void;
  setPlaybackRate: (rate: number) => void;
  setAudioStream: (index: number) => Promise<void>;
  setSubtitleStream: (index: number) => Promise<void>;
  setMaxBitrate: (bitrate: number) => Promise<void>;
  setRepeat: (mode: RepeatMode) => void;
  toggleShuffle: () => void;
  setVideoExpanded: (expanded: boolean) => void;
  setQueueOpen: (open: boolean) => void;
  skipSegment: (segment: MediaSegment) => void;
  setSubtitleOffset: (seconds: number) => void;
  /**
   * How many pixels at the bottom of the video box the player chrome covers.
   * The stage measures it, because the stage owns that DOM; cue placement still
   * happens in exactly one place, below.
   */
  reportChromeObstruction: (px: number) => void;
}

type PlaybackState = Omit<PlaybackContextValue, 'positionSeconds' | 'durationSeconds'>;
const PlaybackContext = createContext<PlaybackState | null>(null);
const ClockContext = createContext({ positionSeconds: 0, durationSeconds: 0 });
const MediaMountContext = createContext<((element: HTMLVideoElement | null) => void) | null>(null);
const MediaRefContext = createContext<React.RefObject<HTMLVideoElement | null> | null>(null);

/**
 * The server could not act as this member — no Jellyfin token, no identity
 * link, or the token was revoked upstream. Distinct from a playback failure
 * because the fix is signing in, not retrying.
 */
export class JellyfinConnectRequiredError extends PlaybackFailure {
  constructor() {
    super('Connect your Jellyfin account to watch.');
    this.name = 'JellyfinConnectRequiredError';
  }
}

/**
 * `/api/jellyfin/stream/info` could not be reached at all: the request itself
 * failed, with no answer. A transcode would fail the same way, so the start
 * says so at once instead of retrying.
 */
class StreamUnreachableError extends PlaybackFailure {
  constructor() {
    super("The stream couldn't be reached. Check the connection and try again.");
    this.name = 'StreamUnreachableError';
  }
}

/**
 * What the viewer is told when a start fails.
 *
 * Only a `PlaybackFailure` carries words meant for them. The browser's own
 * errors do not: on native HLS a stream that will not load rejects `play()`
 * with a DOMException, and Safari's message for it is "The operation is not
 * supported." Those get Helprr's wording, and the raw error goes to the console,
 * which the client log captures.
 */
function startFailureMessage(cause: unknown, fallback: string): string {
  if (cause instanceof PlaybackFailure) return cause.message;
  console.warn('[Jellyfin] playback start failed', cause);
  return fallback;
}

async function fetchStream(itemId: string, options: PlayOptions): Promise<HelprrStreamInfo> {
  const deviceProfile = getDeviceProfile({
    maxStreamingBitrate: options.maxStreamingBitrate && options.maxStreamingBitrate > 0
      ? options.maxStreamingBitrate
      : effectiveBitrate(0),
    isRetry: options.enableDirectPlay === false,
    enableSsaRender: options.enableSsaRender,
  });
  // Only the request failing outright (offline, DNS, a dropped connection) is
  // a TypeError here; an answer of any status is handled below.
  const res = await fetch('/api/jellyfin/stream/info', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      itemId,
      deviceId: getJellyfinPlaybackDeviceId(),
      deviceName: getJellyfinPlaybackDeviceName(),
      deviceProfile,
      startTimeTicks: options.startTimeTicks,
      mediaSourceId: options.mediaSourceId,
      audioStreamIndex: options.audioStreamIndex,
      subtitleStreamIndex: options.subtitleStreamIndex,
      maxStreamingBitrate: options.maxStreamingBitrate && options.maxStreamingBitrate > 0
        ? options.maxStreamingBitrate
        : undefined,
      enableDirectPlay: options.enableDirectPlay,
      enableDirectStream: options.enableDirectStream,
    }),
  }).catch((cause: unknown) => {
    if (cause instanceof TypeError) throw new StreamUnreachableError();
    throw cause;
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: 'Playback failed' }));
    if (res.status === 409 && body.error === 'jellyfin_connect_required') {
      throw new JellyfinConnectRequiredError();
    }
    throw new PlaybackFailure(typeof body.error === 'string' ? body.error : 'Playback failed');
  }
  return res.json() as Promise<HelprrStreamInfo>;
}

/**
 * A channel's stream holds a tuner until Jellyfin is told to close it, once for
 * each opening: a missing close keeps the tuner busy until Jellyfin restarts,
 * and a second one cuts off another viewer, who shares the stream. A Stopped
 * report naming the stream closes it only when this play was announced
 * (Jellyfin ignores one from a session it does not know while someone else is
 * watching); otherwise the encoder release does.
 */
const announcedLiveStreams = new WeakSet<HelprrStreamInfo>();
const closedLiveStreams = new WeakSet<HelprrStreamInfo>();
function liveStreamToClose(stream: HelprrStreamInfo): string | undefined {
  if (closedLiveStreams.has(stream)) return undefined;
  closedLiveStreams.add(stream);
  return stream.liveStreamId;
}
function reportedLiveStream(event: 'playing' | 'progress' | 'stopped', stream: HelprrStreamInfo): string | undefined {
  if (event === 'stopped') return announcedLiveStreams.has(stream) ? liveStreamToClose(stream) : undefined;
  if (closedLiveStreams.has(stream)) return undefined;
  announcedLiveStreams.add(stream);
  return stream.liveStreamId;
}

function reportBody(event: 'playing' | 'progress' | 'stopped', stream: HelprrStreamInfo, extra: Record<string, unknown>) {
  return JSON.stringify({
    event,
    itemId: stream.item.Id,
    deviceId: getJellyfinPlaybackDeviceId(),
    deviceName: getJellyfinPlaybackDeviceName(),
    mediaSourceId: stream.mediaSource.Id,
    playSessionId: stream.playSessionId,
    playMethod: stream.playMethod,
    liveStreamId: reportedLiveStream(event, stream),
    canSeek: true,
    ...extra,
  });
}

/**
 * Best-effort Stopped report while the page is going away. jellyfin-web does
 * the same thing from a `beforeunload` handler (playbackmanager.js
 * `onAppClose`); `fetch` is not guaranteed to survive unload, so this uses
 * sendBeacon with an explicit JSON blob — the default beacon content type is
 * text/plain, which the route's `request.json()` would still parse, but being
 * explicit keeps the API contract honest.
 */
function beaconStopped(stream: HelprrStreamInfo, positionTicks: number) {
  if (typeof navigator === 'undefined' || typeof navigator.sendBeacon !== 'function') return;
  const body = reportBody('stopped', stream, { positionTicks, isPaused: true });
  navigator.sendBeacon('/api/jellyfin/stream/session', new Blob([body], { type: 'application/json' }));
  if (stream.playSessionId) {
    navigator.sendBeacon(
      '/api/jellyfin/stream/stop-encodings',
      new Blob([stopEncodingsBody(stream)], { type: 'application/json' }),
    );
  }
}

/**
 * Every session report and encoder release is sent `keepalive`, so one sent
 * as the page goes away (closing the PWA right after a failure or a Stop) still
 * reaches the server, and its small answer is read: left unread, the request
 * stayed open until its 10 s timeout cancelled it.
 */
async function report(event: 'playing' | 'progress' | 'stopped', stream: HelprrStreamInfo, extra: {
  positionTicks: number;
  isPaused: boolean;
  volumeLevel: number;
  isMuted: boolean;
  playbackRate: number;
  audioStreamIndex?: number | null;
  subtitleStreamIndex?: number | null;
  repeatMode?: RepeatMode;
  shuffleMode?: 'Sorted' | 'Shuffle';
  playbackStartTimeTicks?: number;
  maxStreamingBitrate?: number;
}, signal?: AbortSignal) {
  await fetch('/api/jellyfin/stream/session', {
    signal,
    keepalive: true,
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      event,
      itemId: stream.item.Id,
      deviceId: getJellyfinPlaybackDeviceId(),
      deviceName: getJellyfinPlaybackDeviceName(),
      mediaSourceId: stream.mediaSource.Id,
      playSessionId: stream.playSessionId,
      playMethod: stream.playMethod,
      liveStreamId: reportedLiveStream(event, stream),
      canSeek: true,
      repeatMode: extra.repeatMode,
      ...extra,
    }),
  }).then((res) => res.arrayBuffer()).catch(() => undefined);
}

function stopEncodingsBody(stream: HelprrStreamInfo) {
  return JSON.stringify({
    playSessionId: stream.playSessionId,
    liveStreamId: liveStreamToClose(stream),
    deviceId: getJellyfinPlaybackDeviceId(),
    deviceName: getJellyfinPlaybackDeviceName(),
  });
}

async function stopEncodings(stream: HelprrStreamInfo, signal?: AbortSignal) {
  await fetch('/api/jellyfin/stream/stop-encodings', {
    signal,
    keepalive: true,
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: stopEncodingsBody(stream),
  }).then((res) => res.arrayBuffer()).catch(() => undefined);
}

/**
 * jellyfin-web's speed tests (bitrateTest.ts `detectBitrateWithEndpointInfo`):
 * a bigger download only when the smaller one came back at least this fast,
 * since a small download on a fast link is over before the connection reaches
 * its speed and reads it slow.
 */
const BANDWIDTH_TESTS = [
  { bytes: 500_000, threshold: 500_000 },
  { bytes: 1_000_000, threshold: 20_000_000 },
  { bytes: 3_000_000, threshold: 50_000_000 },
] as const;
const BANDWIDTH_PROBE_MS = 4_000;

/**
 * Measure the link before Automatic picks its first ceiling, as jellyfin-web
 * does: the tests above in turn, the result the last one that ran.
 *
 * Without it Automatic started every title at a fixed 6 Mbps, which direct-
 * played a 5 Mbps file over a 1.5 Mbps cellular link: about 20 s before the
 * first frame. The Network Information API's estimate is no substitute: iOS
 * Safari has none, and Chrome's ignores private-network hosts, which a
 * self-hosted Helprr usually is (only its top speed caps the result, as
 * jellyfin-web's does). Each test is timed from the response headers, so the round trip
 * is not counted as slowness, and one that runs out of time is measured on
 * what arrived. A test the last result says cannot finish in time is not
 * started: jellyfin-web would wait for its timeout and keep that result
 * anyway. 0 when it cannot tell; null when it did not measure at all
 * (cancelled, or the member has no Jellyfin account linked yet), which leaves
 * the next start free to try again.
 */
async function probeBandwidth(signal: AbortSignal): Promise<number | null> {
  let measured = 0;
  for (const test of BANDWIDTH_TESTS) {
    if (measured && test.bytes * 8_000 / measured >= BANDWIDTH_PROBE_MS) break;
    const result = await timedDownload(test.bytes, signal);
    if (result === null) return signal.aborted || !measured ? null : measured;
    // A failed bigger test keeps the smaller one's result, as jellyfin-web's does.
    if (!result) break;
    measured = result;
    if (result < test.threshold) break;
  }
  return measured;
}

/** One timed download of `bytes` from Helprr; see `probeBandwidth`. */
async function timedDownload(bytes: number, signal: AbortSignal): Promise<number | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), BANDWIDTH_PROBE_MS);
  const cancel = () => controller.abort();
  signal.addEventListener('abort', cancel, { once: true });
  let received = 0;
  let started = 0;
  try {
    const res = await fetch(`/api/jellyfin/stream/bitrate-test?size=${bytes}`, {
      cache: 'no-store',
      signal: controller.signal,
    });
    if (res.status === 409) return null;
    if (!res.ok || !res.body) return 0;
    started = performance.now();
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
    }
  } catch {
    // Out of time (or offline): what arrived is still a measurement.
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
  }
  if (signal.aborted) return null;
  // Safari's clock moves in whole milliseconds, and on a fast link the whole
  // test can be there when the headers are: 0 ms, not a failed test.
  const elapsed = Math.max(1, performance.now() - started);
  return started && received >= 32_000 ? received * 8_000 / elapsed : 0;
}

/** The connection's top speed in Mbps, where the browser reports one (Chrome on Android). */
function downlinkMaxMbps(): number | undefined {
  return (navigator as Navigator & { connection?: { downlinkMax?: number } }).connection?.downlinkMax;
}

async function fetchCatalogItems(params: Record<string, string>, signal?: AbortSignal): Promise<JellyfinItem[]> {
  const search = new URLSearchParams(params);
  const res = await fetch(`/api/jellyfin/catalog/items?${search}`, { signal });
  if (!res.ok) throw new PlaybackFailure('Unable to load the playback queue');
  const data = await res.json() as { items?: JellyfinItem[] };
  return data.items ?? [];
}

/**
 * A resolved play request: what goes in the queue, and which entry of it the
 * caller actually asked for.
 *
 * The start index has to travel with the items. Playing episode 5 of a
 * thirteen-episode show queues all thirteen, and the one thing the queue must
 * agree with the player about is which of them is on screen.
 */
interface Playable {
  items: JellyfinItem[];
  startIndex: number;
}

/**
 * How many episodes a series queue holds.
 *
 * Every episode of the show, in broadcast order, because that is what the
 * queue panel lists and what "next episode" has to be able to cross a season
 * boundary for. Bounded so a thousand-episode show cannot turn one Play into a
 * multi-megabyte payload; libraries past this are served the first 500, and
 * playback still advances normally within them.
 */
const SERIES_QUEUE_LIMIT = 500;

/**
 * How long libass gets to size its canvas, once the video has dimensions and it
 * has been asked to resize, before it is treated as failed.
 *
 * Generous on purpose: being wrong in the impatient direction would cost a
 * needless transcode.
 */
const ASS_RENDER_PROBE_MS = 4000;

/** Every episode of a series (or of one season, by its id), in season-then-episode order. */
async function seriesEpisodes(seriesId: string, signal?: AbortSignal): Promise<JellyfinItem[]> {
  return fetchCatalogItems({
    parentId: seriesId,
    includeItemTypes: 'Episode',
    recursive: 'true',
    sortBy: 'ParentIndexNumber,IndexNumber',
    limit: String(SERIES_QUEUE_LIMIT),
  }, signal);
}

/**
 * The member's own Next Up for a series, if Jellyfin has one.
 *
 * Keyed by series even when a season was asked for: `/Shows/NextUp` has no
 * season filter, and the caller scopes the answer to the season it wants.
 */
async function nextUpEpisode(seriesId: string, signal?: AbortSignal): Promise<JellyfinItem | null> {
  const res = await fetch(`/api/jellyfin/catalog/next-up?seriesId=${encodeURIComponent(seriesId)}`, { signal })
    .catch(() => null);
  if (!res?.ok) return null;
  const data = await res.json().catch(() => null) as { items?: JellyfinItem[] } | null;
  return data?.items?.[0] ?? null;
}

/**
 * Flatten resolved play requests into one queue, and translate the caller's
 * index into an index into it.
 *
 * `startIndex` is an index into what the caller passed, and each of those can
 * expand into many queue entries — a series into its episodes, an album into
 * its tracks. Used directly, playing episode 5 of a thirteen-episode show
 * landed on episode 1: the request had become a thirteen-item queue while the
 * caller was still saying "index 0".
 */
export function flattenPlayables(
  resolved: Playable[],
  startIndex: number,
): { items: JellyfinItem[]; index: number } {
  const wanted = Math.min(Math.max(0, startIndex), Math.max(0, resolved.length - 1));
  const items: JellyfinItem[] = [];
  let index = 0;
  resolved.forEach((entry, entryIndex) => {
    if (entryIndex === wanted) index = items.length + entry.startIndex;
    items.push(...entry.items);
  });
  return { items, index: Math.min(index, Math.max(0, items.length - 1)) };
}

/** `fromNextUp`: the queue must hold the episode the show goes on from, as Play starts there. */
async function resolvePlayable(item: JellyfinItem, signal?: AbortSignal, fromNextUp = true): Promise<Playable> {
  if (item.Type === 'Playlist') {
    // In the playlist's own order, which Jellyfin keeps only when it is not
    // asked recursively, and with every kind of title it holds. Collapsing,
    // Jellyfin's "group movies into collections", would put a collection in a
    // film's place.
    const items = await fetchCatalogItems({ parentId: item.Id, recursive: 'false', collapseBoxSetItems: 'false', sortBy: 'Default', limit: '200' }, signal);
    return { items: items.length ? items : [item], startIndex: 0 };
  }
  if (item.Type === 'MusicAlbum' || item.Type === 'Folder') {
    const items = await fetchCatalogItems({
      parentId: item.Id,
      includeItemTypes: item.Type === 'MusicAlbum' ? 'Audio' : 'Audio,Video,Movie,Episode',
      recursive: 'true',
      // Disc, then track.
      sortBy: item.Type === 'MusicAlbum' ? 'ParentIndexNumber,IndexNumber' : 'SortName',
      limit: '200',
    }, signal);
    return { items: items.length ? items : [item], startIndex: 0 };
  }
  if (item.Type === 'MusicArtist') {
    const items = await fetchCatalogItems({
      artistIds: item.Id,
      includeItemTypes: 'Audio',
      recursive: 'true',
      sortBy: 'Album,ParentIndexNumber,IndexNumber',
      limit: '200',
    }, signal);
    return { items: items.length ? items : [item], startIndex: 0 };
  }
  if (item.Type === 'BoxSet') {
    const items = await fetchCatalogItems({
      parentId: item.Id,
      recursive: 'true',
      includeItemTypes: 'Movie,Episode,Video',
      sortBy: 'SortName',
      limit: '200',
    }, signal);
    return { items: items.length ? items : [item], startIndex: 0 };
  }

  /**
   * Series, season and episode all queue the *whole show*, and only differ in
   * where they start.
   *
   * jellyfin-web queues from the played episode onward and nothing before it
   * (playbackManager `translateItemsForPlayback` filters the episode list with
   * a `foundItem` flag), which is fine for its purpose — it has no episode
   * panel in the player, only auto-advance. Ours does, and inheriting that
   * shape is exactly what made it wrong: starting episode 5 of thirteen gave a
   * nine-item list whose first entry was the episode playing, so the panel
   * reported "Queue · 9" and highlighted row 1. There is no way to show a
   * series' episodes from a queue that begins at the current one, so the queue
   * carries the series and the index carries the position — which is also what
   * lets "next" cross into the following season.
   */
  if (item.Type === 'Series' || item.Type === 'Season') {
    const seriesId = (item.Type === 'Season' ? item.SeriesId : item.Id) || item.Id;
    let episodes = await seriesEpisodes(seriesId, signal);
    if (episodes.length === 0) return { items: [item], startIndex: 0 };
    // Asking for a season means starting inside that season, even though the
    // queue runs the length of the series.
    const wanted = (candidate: JellyfinItem) => item.Type !== 'Season' || candidate.SeasonId === item.Id
      || (item.IndexNumber != null && candidate.ParentIndexNumber === item.IndexNumber);
    const nextUp = await nextUpEpisode(seriesId, signal);
    const upNext = nextUp && wanted(nextUp) ? nextUp : null;
    // What should start is past SERIES_QUEUE_LIMIT: queue its season instead,
    // or a long show started again from its first episode.
    if (!episodes.some(wanted) || ((fromNextUp || item.Type === 'Season') && upNext && !episodes.some((candidate) => candidate.Id === upNext.Id))) {
      const seasonId = item.Type === 'Season' ? item.Id : upNext?.SeasonId;
      const season = seasonId ? await seriesEpisodes(seasonId, signal) : [];
      if (season.length > 0) episodes = season;
    }
    const scope = episodes.filter(wanted);
    const pool = scope.length > 0 ? scope : episodes;
    const pick = (upNext && pool.find((candidate) => candidate.Id === upNext.Id))
      ?? pool.find((candidate) => !candidate.UserData?.Played)
      ?? pool[0];
    const at = pick ? episodes.findIndex((candidate) => candidate.Id === pick.Id) : 0;
    return { items: episodes, startIndex: Math.max(0, at) };
  }

  if (item.Type === 'Episode' && item.SeriesId) {
    const episodes = await seriesEpisodes(item.SeriesId, signal);
    const at = episodes.findIndex((candidate) => candidate.Id === item.Id);
    if (at >= 0) return { items: episodes, startIndex: at };
    // A missing episode is past the limit above, so its season is the queue, or
    // Jellyfin does not file it under this series; then play it on its own
    // rather than dropping the viewer somewhere else in the show.
    const season = item.SeasonId ? await seriesEpisodes(item.SeasonId, signal) : [];
    const inSeason = season.findIndex((candidate) => candidate.Id === item.Id);
    if (inSeason >= 0) return { items: season, startIndex: inSeason };
  }

  return { items: [item], startIndex: 0 };
}

/** How long "add to queue" waits for a container's contents before giving up on it. */
const QUEUE_LOOKUP_TIMEOUT_MS = 15_000;
/**
 * How long Play may spin on a stream that has loaded nothing yet before it
 * fails as a start that never began (with Retry). A paused start on an iPhone
 * is ready without loading (play-media.ts, `native`), so Play is what loads
 * it, and one that then never loads and never errors would otherwise spin for
 * good. 45 s: the owner judged 30 s too short for a first load (2026-10-19),
 * and a 4K transcode restart took about 20 s.
 */
const PLAY_LOAD_LIMIT_MS = 45_000;
const CHANNEL_STOPPED = 'This channel stopped sending. Try again or pick another one.';

function clearPlayDeadline(ref: { current: ReturnType<typeof setTimeout> | null }): void {
  if (ref.current) clearTimeout(ref.current);
  ref.current = null;
}

const CONTAINER_TYPES = ['Series', 'Season', 'BoxSet', 'MusicAlbum', 'MusicArtist', 'Playlist', 'Folder', 'CollectionFolder'];

/** Something that holds playable items and has no stream of its own. */
function isContainer(item: JellyfinItem): boolean {
  return Boolean(item.IsFolder) || CONTAINER_TYPES.includes(item.Type ?? '');
}

/**
 * What "add to queue" appends for an item: itself, or what it holds.
 *
 * A series, season, album or collection queued as it stood was a row the
 * player reached and could not start. Anything else goes in as it is, a live
 * channel included. Unlike Play, which queues a whole show so it can start
 * anywhere in it, a queued season is only that season.
 */
async function queueableItems(item: JellyfinItem, signal: AbortSignal): Promise<JellyfinItem[]> {
  if (!isContainer(item)) return [item];
  const { items } = await resolvePlayable(item, signal, false);
  const held = item.Type === 'Season'
    ? items.filter((candidate) => candidate.SeasonId === item.Id
      || (item.IndexNumber != null && candidate.ParentIndexNumber === item.IndexNumber))
    : items;
  // An empty container resolves to itself.
  return held.filter((candidate) => !isContainer(candidate));
}

function shuffleInPlace<T>(items: T[]): T[] {
  const next = [...items];
  for (let i = next.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [next[i], next[j]] = [next[j], next[i]];
  }
  return next;
}

function clearTextTracks(el: HTMLVideoElement) {
  el.querySelectorAll('track').forEach((track) => track.remove());
}

/**
 * Where one cue sits, given the viewer's vertical-position setting.
 *
 * A negative position counts lines up from the bottom, so a two-line cue has to
 * start a line higher to leave its last line where a one-line cue sits. That is
 * jellyfin-web's rule verbatim (htmlVideoPlayer/plugin.js `renderTracksEvents`).
 */
export function cueLineFor(line: number, text: string): number {
  const lineCount = (text.match(/\n/g) ?? []).length;
  return line < 0 ? line - lineCount : line;
}

/**
 * The `lineAlign` that puts a cue box's bottom edge on a percentage `line`.
 *
 * The spec says 'end'. Gecko swaps 'end' and 'center' there: 'end' centres the
 * box on the line and 'center' ends it on it (Firefox 150, measured on a plain
 * page with one to three lines, 2026-10-17), so with 'end' every line past the
 * first of a cue sat on the seek bar. Writing the value and reading it back
 * cannot tell, so ask the engine's name. Should Gecko correct this, 'center'
 * straddles the line, which is no worse than 'end' does today.
 */
export function cueBottomLineAlign(userAgent: string): LineAlignSetting {
  // Gecko's own token. Blink and WebKit only say "like Gecko".
  return /\bGecko\/\d/.test(userAgent) ? 'center' : 'end';
}

/**
 * Position a track's cues from that setting.
 *
 * One writer, deliberately: jellyfin-web sets `cue.line` here and nowhere else,
 * and a second writer in the player chrome is what used to silently override
 * the viewer's choice.
 *
 * Returns how far the caller must raise the element's cue container, in px,
 * which is non-zero only in an engine that cannot place the cue itself.
 */
export function applyCueLine(track: TextTrack, line: number, obstruction = 0, videoHeight = 0): number {
  const cues = Array.from(track.cues ?? []) as VTTCue[];
  if (cues.length === 0) return 0;

  // While the chrome is up, place the box's bottom edge against the top of it
  // rather than counting rows from the viewport floor — see cueBottomPercent.
  let percent = cueBottomPercent(videoHeight, obstruction);
  let lift = 0;
  const bottomAlign = cueBottomLineAlign(typeof navigator === 'undefined' ? '' : navigator.userAgent);
  if (percent !== null) {
    const probe = cues[0];
    // A UA without `lineAlign` anchors a percentage line at the box's *top*,
    // which draws the cue through the seek bar. Blink is that UA, and writing
    // the property and reading it back cannot catch it: with no `lineAlign` on
    // the cue interface the write just adds a plain property that reads 'end'
    // and changes nothing. Ask the interface, and where it is missing sit the
    // cue on the container's floor and have the caller raise the container.
    if (!('lineAlign' in Object.getPrototypeOf(probe))) {
      // Not at 0, the chrome covering the whole box: a top anchor is what that
      // asks for, and raising the container that far takes the cue out of it.
      if (percent > 0) {
        percent = null;
        lift = obstruction;
      }
    } else {
      probe.snapToLines = false;
      probe.lineAlign = bottomAlign;
      // The attribute exists but does not take: rows, as before the chrome.
      if (probe.lineAlign !== bottomAlign) percent = null;
    }
  }

  for (const cue of cues) {
    if (percent !== null) {
      cue.snapToLines = false;
      cue.lineAlign = bottomAlign;
      cue.line = percent;
      continue;
    }
    // Both, and in this order. Jellyfin writes its cues as `line:90%`, which
    // parses to snapToLines false — and with that flag false `line` is a
    // percentage, so a negative position would place the cue above the top of
    // the frame instead of a few lines up from the bottom. jellyfin-web never
    // meets this because it builds its cues itself, where snapToLines defaults
    // to true.
    cue.snapToLines = true;
    // Reset too: a cue left anchored 'end' by the branch above would otherwise
    // read its row from the wrong edge of the box.
    cue.lineAlign = 'start';
    cue.line = cueLineFor(lift > 0 ? -1 : line, cue.text);
  }
  return lift;
}

/** The delay each text track's cues carry now, so a new one moves them by the difference. */
const cueDelays = new WeakMap<TextTrack, number>();

/** Show a text track's cues this many seconds later (earlier when negative). */
export function delayCues(track: TextTrack, seconds: number) {
  const cues = Array.from(track.cues ?? []);
  const move = seconds - (cueDelays.get(track) ?? 0);
  if (cues.length === 0 || move === 0) return;
  for (const cue of cues) {
    cue.startTime += move;
    cue.endTime += move;
  }
  cueDelays.set(track, seconds);
}

/**
 * Raise the element's cue container, for the engine that cannot anchor a cue
 * by its bottom edge. The rule that reads this is in globals.css.
 */
function liftCueContainer(el: HTMLMediaElement, px: number) {
  if (px > 0) {
    el.dataset.cueLift = '';
    el.style.setProperty('--hpr-cue-lift', `${px}px`);
  } else {
    delete el.dataset.cueLift;
    el.style.removeProperty('--hpr-cue-lift');
  }
}

/**
 * Whether this subtitle track can only be shown by re-requesting the stream.
 *
 * Anything Jellyfin has to encode into the picture (PGS, VOBSUB) needs a new
 * transcode, and so does an embedded track while one is already running.
 * Everything else is a text track the element can be handed directly, which is
 * the distinction jellyfin-web draws in `setSubtitleStreamIndex`.
 */
export function subtitleNeedsOwnStream(stream: HelprrStreamInfo, index: number | null): boolean {
  if (index == null || index < 0) return false;
  const track = stream.subtitleTracks.find((candidate) => candidate.index === index);
  if (!track) return false;
  return track.deliveryMethod === 'Encode'
    || (track.deliveryMethod === 'Embed' && stream.playMethod === 'Transcode');
}

function fontUrls(stream: HelprrStreamInfo): string[] {
  return (stream.mediaSource.MediaAttachments ?? [])
    .filter((attachment) => {
      const mime = (attachment.MimeType || '').toLowerCase();
      const name = (attachment.FileName || '').toLowerCase();
      return mime.includes('font') || /\.(ttf|otf|woff2?)$/.test(name);
    })
    .map((attachment) => attachment.DeliveryUrl)
    .filter((url): url is string => Boolean(url));
}

/**
 * Resolve once the element has a real layout box, or give up after `timeoutMs`.
 *
 * Only libass needs this: it measures the element it is handed and refuses to
 * start on a zero-sized one. Giving up rather than waiting forever keeps a
 * never-laid-out element from stalling playback — it just leaves libass to fail
 * the way it already did.
 */
export function waitForLayout(el: HTMLElement, timeoutMs = 2000): Promise<void> {
  const sized = () => el.clientWidth > 0 && el.clientHeight > 0;
  if (sized()) return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      observer.disconnect();
      clearTimeout(timer);
      resolve();
    };
    const observer = new ResizeObserver(() => { if (sized()) finish(); });
    observer.observe(el);
    const timer: ReturnType<typeof setTimeout> = setTimeout(finish, timeoutMs);
  });
}

const VIDEO_DIMENSION_EVENTS = ['loadedmetadata', 'loadeddata', 'resize'] as const;

/**
 * Run `callback` once the video knows its own dimensions: straight away when it
 * already does, otherwise at the first event that finds them. Returns a cancel.
 *
 * `loadedmetadata` alone is not that event. For native HLS, Safari fires it
 * while `videoWidth` is still 0 and fills the dimensions in by `loadeddata`.
 */
export function whenVideoHasDimensions(el: HTMLVideoElement, callback: () => void): () => void {
  if (el.videoWidth > 0) {
    callback();
    return () => {};
  }
  const cancel = () => {
    for (const type of VIDEO_DIMENSION_EVENTS) el.removeEventListener(type, check);
  };
  const check = () => {
    if (el.videoWidth <= 0) return;
    cancel();
    callback();
  };
  for (const type of VIDEO_DIMENSION_EVENTS) el.addEventListener(type, check);
  return cancel;
}

/**
 * The position to report, which is not always the one the element shows.
 *
 * Until a freshly attached stream has reached the offset it was started at,
 * the element reads zero, and reporting that would move the member's resume
 * point back to the beginning.
 */
export function positionToReport(el: HTMLMediaElement | null, stream: HelprrStreamInfo, reachedStart: boolean): number {
  // A progressive transcode's element counts from where the stream was started.
  if (reachedStart) return secondsToTicks(el?.currentTime ?? 0) + stream.transcodingOffsetTicks;
  return stream.startTimeTicks || secondsToTicks(el?.currentTime ?? 0);
}

/**
 * Claim the next start attempt, before anything is awaited.
 *
 * A restart is stop-then-start and the stop is a network round trip, so two
 * quick changes both enter it holding the same live session and reach the start
 * in whichever order the server answers their stops. Arriving last was what
 * won, which is how a third click on PGS could settle on the ASS track chosen
 * second. Claiming here, synchronously, leaves the newest request the only one
 * that gets through: jellyfin-web has this for free because it mutates one
 * `playerData` before it awaits anything.
 */
/**
 * A transcode served as one progressive file rather than HLS. Jellyfin starts
 * it at the requested position, so moving inside it is a stop and a fresh
 * stream, not a seek on the element.
 */
function isProgressiveTranscode(stream: HelprrStreamInfo): boolean {
  const isHls = stream.mimeType.toLowerCase().includes('mpegurl') || stream.mediaUrl.includes('.m3u8');
  return stream.playMethod === 'Transcode' && !isHls;
}

/**
 * How long a run of skips on a progressive transcode waits for the next press
 * before restarting the stream once at the final position. Tapping +10 three
 * times used to start three streams, two of them thrown away.
 */
const SKIP_BURST_MS = 400;

export function reserveStart(token: { current: number }): () => boolean {
  const claimed = token.current + 1;
  token.current = claimed;
  return () => token.current === claimed;
}

export function JellyfinPlaybackProvider({ children }: { children: ReactNode }) {
  const mediaRef = useRef<HTMLVideoElement | null>(null);
  const [mountedMedia, setMountedMedia] = useState<HTMLVideoElement | null>(null);
  const mountMedia = useCallback((element: HTMLVideoElement | null) => {
    mediaRef.current = element;
    setMountedMedia(element);
  }, []);
  const subtitleAppearance = useUIStore((state) => state.subtitleAppearance);
  const canUseJellyfin = useCan('jellyfin.view');
  const cueLineRef = useRef(subtitleCueLine(subtitleAppearance.verticalPosition));
  const obstructionRef = useRef(0);
  const hlsRef = useRef<{ destroy: () => void; stopLoad: () => void } | null>(null);
  const assRef = useRef<{ dispose?: () => void; resize?: () => void } | null>(null);
  /**
   * Whether libass has already failed on this device.
   *
   * It has two ways to fail (see `fallBackToBurnIn`), and jellyfin-web, which
   * pins the same libass build, turns a failure into a playback error. Rather
   * than copy that, the first failure is remembered and every stream from then
   * on asks Jellyfin to burn the subtitles in, which works everywhere at the
   * cost of a transcode.
   *
   * A ref, not state: the profile for the very next request has to see it, and
   * a render later would be too late.
   */
  const assRenderBrokenRef = useRef(false);
  /** Cancels the pending check that libass actually sized its canvas. */
  const assProbeRef = useRef<(() => void) | null>(null);
  /**
   * `restartWith`, reachable from `applySubtitleTrack` above it.
   *
   * The burn-in fallback has to restart the stream, but naming `restartWith` as
   * a dependency that far up the component would read it in its own temporal
   * dead zone on every render.
   */
  const restartRef = useRef<((patch: PlayOptions) => Promise<void>) | null>(null);
  const streamRef = useRef<HelprrStreamInfo | null>(null);
  /**
   * The stream a terminal failure has retired: reported Stopped and released,
   * or found to have nothing to report (Jellyfin never heard it was playing).
   *
   * It stays on the player after the failure, for Retry and its position, so
   * Stop, a switch to another title or the page going away would otherwise
   * report it (again) and release its encoder a second time.
   */
  const failedStopRef = useRef<HelprrStreamInfo | null>(null);
  /**
   * The stream Jellyfin was last told is playing here, until it is told that
   * stopped. A failure only reports Stopped for a title Jellyfin lists: a
   * first start that never played has nothing to end, and its report would
   * still write the title's resume point.
   */
  const announcedRef = useRef<HelprrStreamInfo | null>(null);
  /** Whether Jellyfin was last told the stream is paused: the start report
   *  and every progress report set it, so a pause or resume is reported once,
   *  as it happens (see the progress effect). */
  const reportedPauseRef = useRef<{ stream: HelprrStreamInfo; paused: boolean } | null>(null);
  // The latest start report: progress reports go out after it, so a quick
  // pause can't reach Jellyfin before the start's isPaused: false and be undone.
  const reportChainRef = useRef<Promise<unknown>>(Promise.resolve());
  const queueRef = useRef<JellyfinItem[]>([]);
  const indexRef = useRef(0);
  const orderRef = useRef<JellyfinItem[]>([]);
  // Queue additions in the order they were asked for, and a count of the times
  // the queue was replaced or cleared, so an addition is only ever applied to
  // the queue it was asked for; see `addToQueue`.
  const queueAdditionsRef = useRef<Promise<void>>(Promise.resolve());
  const queueEpochRef = useRef(0);
  // What has been added to the current queue since it was started. A Play
  // assigns the queue again as its container expands, and has to put these back.
  const queueAddedRef = useRef<JellyfinItem[]>([]);
  const progressTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const playDeadlineRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** The stream a second try as a transcode is replacing. */
  const retryingRef = useRef<HelprrStreamInfo | null>(null);
  /** The report and release of the stream that failed last, bounded to 20 s. */
  const failureReleaseRef = useRef<Promise<void>>(Promise.resolve());
  /**
   * Which start attempt is current.
   *
   * Every startItem is a chain of awaits — PlaybackInfo, attach, the Playing
   * report — and picking a second episode while the first is mid-chain used to
   * leave both of them writing status, stream and error state in whatever order
   * they happened to finish. A superseded attempt now stops at its next
   * checkpoint instead of reporting its own outcome over the live one.
   */
  const startTokenRef = useRef(0);
  const expansionRef = useRef<AbortController | null>(null);
  /** The owner `playItems` passes to its start: a fresh pick, not a continuation. */
  const freshPickRef = useRef<(() => boolean) | null>(null);
  useEffect(() => () => {
    startTokenRef.current += 1;
    expansionRef.current?.abort();
  }, []);
  const playbackStartRef = useRef(0);
  const subtitleOffsetRef = useRef(0);
  /**
   * The tracks the viewer asked for, held where they can be read synchronously.
   *
   * jellyfin-web keeps these on its mutable `playerData` and reads them back in
   * `changeStream`. Held only in React state they were read through callback
   * closures, so switching audio and then subtitles before the first re-render
   * landed sent the *previous* audio index back to Jellyfin and reverted the
   * track the viewer had just chosen.
   */
  const audioIndexRef = useRef<number | null>(null);
  const subtitleIndexRef = useRef<number | null>(null);
  /**
   * Whether the viewer wants playback paused, latched from their own play and
   * pause actions.
   *
   * The media element cannot answer this during a restart. `attachMedia` plays
   * it so it will load and seek, so for a few hundred milliseconds a paused
   * title reads `paused === false`; a second track change landing inside that
   * window read the transient value and resumed a stream the viewer had paused.
   * Same trap as the transient `currentTime` zero that `positionToReport`
   * exists to avoid, and the same answer: trust what was asked for, not what
   * the element momentarily shows.
   */
  const pausedIntentRef = useRef(false);
  /**
   * Whether the element has actually arrived at the position it was started at.
   *
   * A restarted HLS transcode attaches at currentTime 0 and only jumps to the
   * requested offset once hls.js has the level details — measured at around six
   * seconds against a 4K HDR transcode, against a ten-second progress cycle.
   * Every progress and stop report writes the resume point straight to the
   * member's item data, so reporting that transient zero is what would throw
   * away where they had got to.
   */
  const reachedStartRef = useRef(false);
  /**
   * Where a new `el.src` stream is put once its metadata arrives (see
   * `attachMedia`). A seek before then moves it: Safari's own HLS can sit
   * paused without metadata for a whole 4K reload, and the start would
   * otherwise put the element back where the restart began.
   */
  const loadStartRef = useRef(0);
  /**
   * hls.js could not reach the current attempt's stream: its latest network
   * event was a connection failure (no HTTP status, not a timeout) and nothing
   * has loaded since. Reset by every start attempt.
   */
  const unreachableRef = useRef(false);
  /**
   * The latest start attempt's request, whether its stream attached, and where
   * Retry should start, taken when it failed (before teardown resets the clock).
   */
  const lastRequestRef = useRef<{ itemId: string; request: PlayOptions; attached: boolean; token: number; retryTicks?: number } | null>(null);
  const shuffledRef = useRef(false);
  const repeatRef = useRef<RepeatMode>('RepeatNone');

  const [queue, setQueue] = useState<JellyfinItem[]>([]);
  const [index, setIndex] = useState(0);
  const [stream, setStream] = useState<HelprrStreamInfo | null>(null);
  const [status, setStatus] = useState<PlaybackContextValue['status']>('idle');
  const [error, setError] = useState<string | null>(null);
  const [needsJellyfinConnect, setNeedsJellyfinConnect] = useState(false);
  const positionRef = useRef(0);
  const [positionSeconds, setClockPosition] = useState(0);
  const setPositionSeconds = useCallback((value: number) => { positionRef.current = value; setClockPosition(value); }, []);
  // A run of skips on a progressive transcode, still gathering (see `skip`).
  // Anything else that moves or restarts the stream drops it, or its timer
  // would land later and undo that move.
  const pendingSkipRef = useRef<{ target: number; itemId: string | undefined; timer: ReturnType<typeof setTimeout> } | null>(null);
  const cancelPendingSkip = useCallback(() => {
    if (pendingSkipRef.current) clearTimeout(pendingSkipRef.current.timer);
    pendingSkipRef.current = null;
  }, []);
  const [durationSeconds, setDurationSeconds] = useState(0);
  const [volume, setVolumeState] = useState(1);
  const [muted, setMutedState] = useState(false);
  const [playbackRate, setPlaybackRateState] = useState(1);
  const [maxBitrate, setMaxBitrateState] = useState(0);
  const bandwidthRef = useRef(new PlaybackBandwidthEstimate());
  /**
   * The speed test in flight (see `probeBandwidth`). Shared by every start that
   * arrives while it runs: two at once would split the link and both measure
   * it slow. Stop cancels it.
   */
  const probeRef = useRef<{ done: Promise<void>; controller: AbortController } | null>(null);
  const measureLink = useCallback((mayLower = true) => {
    if (!probeRef.current) {
      const controller = new AbortController();
      const done = probeBandwidth(controller.signal)
        .then((bitsPerSecond) => {
          if (bitsPerSecond !== null && !controller.signal.aborted) bandwidthRef.current.seed(bitsPerSecond, Date.now(), downlinkMaxMbps(), mayLower);
        })
        .finally(() => {
          if (probeRef.current?.controller === controller) probeRef.current = null;
        });
      probeRef.current = { done, controller };
    }
    return probeRef.current.done;
  }, []);
  // A measurement belongs to the network it was made on. Chrome reports a
  // connection change; going offline and back is a change everywhere; iOS
  // reports neither, so a page hidden for a long while (the phone in a pocket,
  // the home-screen app in the background) counts as one too. Chrome also
  // fires `change` whenever its speed and latency estimates move, so only a
  // new connection type or estimate class counts: each drop starts the next
  // restart of the title at 6 Mbps. The price: desktop Chrome reports no
  // `type` and its class sits at 4g, so a move from Wi-Fi to a phone hotspot
  // goes unnoticed there, and so does Wi-Fi to another Wi-Fi on Android. The
  // fast-link TTL (10 min above 20 Mbps) still bounds how long it is trusted.
  useEffect(() => {
    const changed = () => bandwidthRef.current.networkChanged();
    const connection = (navigator as Navigator & { connection?: EventTarget & { type?: string; effectiveType?: string } }).connection;
    const kind = () => `${connection?.type ?? ''}|${connection?.effectiveType ?? ''}`;
    let lastKind = kind();
    const onConnectionChange = () => {
      const next = kind();
      if (next === lastKind) return;
      lastKind = next;
      changed();
    };
    let hiddenAt = 0;
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') hiddenAt = Date.now();
      else if (hiddenAt && Date.now() - hiddenAt > LONG_HIDDEN_MS) changed();
    };
    connection?.addEventListener?.('change', onConnectionChange);
    window.addEventListener('online', changed);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      connection?.removeEventListener?.('change', onConnectionChange);
      window.removeEventListener('online', changed);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);
  /**
   * Sessions whose encoder this player has already asked Jellyfin to stop.
   *
   * Several paths reach the same session: a restart releases the old one
   * before asking for its replacement and the restart's failure path releases
   * what is on the player; a stream can fail twice (hls.js, then the element);
   * Retry can fail the same way again. Each asked once.
   */
  const releasedRef = useRef(new Set<string>());
  const releaseEncodings = useCallback((stream: HelprrStreamInfo | null | undefined, signal?: AbortSignal) => {
    if (!stream?.playSessionId || releasedRef.current.has(stream.playSessionId)) return Promise.resolve();
    releasedRef.current.add(stream.playSessionId);
    return stopEncodings(stream, signal);
  }, []);
  const [effectiveMaxBitrate, setEffectiveMaxBitrate] = useState(effectiveBitrate(0));
  useEffect(() => {
    try {
      const choice = normalizeBitrateChoice(Number(localStorage.getItem(PLAYBACK_POLICY_KEY) ?? 0));
      // eslint-disable-next-line react-hooks/set-state-in-effect -- restore the saved bitrate policy from localStorage after hydration
      setMaxBitrateState(choice);
      setEffectiveMaxBitrate(effectiveBitrate(choice));
    } catch { /* Storage can be disabled. The default remains usable. */ }
  }, []);
  const [repeat, setRepeat] = useState<RepeatMode>('RepeatNone');
  const [shuffled, setShuffled] = useState(false);
  const [videoExpanded, setVideoExpanded] = useState(false);
  const [queueOpen, setQueueOpen] = useState(false);
  const [segments, setSegments] = useState<MediaSegment[]>([]);
  const [audioStreamIndex, setAudioStreamIndex] = useState<number | null>(null);
  const [subtitleStreamIndex, setSubtitleStreamIndex] = useState<number | null>(null);
  const [subtitleOffsetSeconds, setSubtitleOffsetSeconds] = useState(0);

  const item = queue[index] ?? null;

  const clearTimers = () => {
    if (progressTimer.current) {
      clearInterval(progressTimer.current);
      progressTimer.current = null;
    }
  };

  /**
   * Give up on client-side ASS and have Jellyfin burn it into the picture.
   *
   * Reached from two different failures, because libass has two ways to not
   * work: it either calls `onError`, or it builds its canvas and never sizes
   * it. Idempotent — one broken renderer must not restart the stream twice.
   */
  const fallBackToBurnIn = useCallback((reason: string) => {
    assRef.current = null;
    if (assRenderBrokenRef.current) return;
    assRenderBrokenRef.current = true;
    console.warn(`[Jellyfin] ASS renderer unavailable (${reason}); using burned-in subtitles`);
    void restartRef.current?.({});
  }, []);

  /** Tear down whatever is rendering subtitles, leaving the video alone. */
  const destroySubtitles = useCallback(() => {
    assProbeRef.current?.();
    assProbeRef.current = null;
    try { assRef.current?.dispose?.(); } catch { /* already torn down */ }
    assRef.current = null;
    if (mediaRef.current) {
      clearTextTracks(mediaRef.current);
      // The element outlives the track, and a raise left on it would move
      // whatever cues it shows next.
      liftCueContainer(mediaRef.current, 0);
    }
  }, []);

  /**
   * The title's last frame, kept over the element while a restart of it loads
   * (see `holdFrame`), and the wait for the new stream's first frame that
   * takes it down.
   */
  const frameHoldRef = useRef<{ hold: FrameHold; cancel?: () => void } | null>(null);
  const releaseFrameHold = useCallback(() => {
    frameHoldRef.current?.cancel?.();
    frameHoldRef.current?.hold.release();
    frameHoldRef.current = null;
  }, []);
  /** `keepFrame`: a restart of the title on screen is attaching (attachMedia). */
  const destroyPlayers = useCallback((keepFrame = false) => {
    hlsRef.current?.destroy();
    hlsRef.current = null;
    destroySubtitles();
    if (!keepFrame) releaseFrameHold();
  }, [destroySubtitles, releaseFrameHold]);

  /**
   * Render one subtitle track onto the element that is already playing.
   *
   * Separate from attachMedia because switching between text tracks does not
   * need a new stream: jellyfin-web only re-requests one when the old or new
   * track has to be burned in (playbackmanager.js `setSubtitleStreamIndex`).
   * `index` below zero means "off", which is just the teardown.
   */
  const applySubtitleTrack = useCallback(async (
    next: HelprrStreamInfo,
    index: number | null,
    isCurrent = () => streamRef.current === next,
  ) => {
    const el = mediaRef.current;
    if (!el || !isCurrent()) return;
    destroySubtitles();
    if (index == null || index < 0) return;
    // A track Jellyfin is burning in has no URL and nothing to attach — the
    // pixels already carry it.
    const selected = next.subtitleTracks.find((track) => track.index === index && track.deliveryMethod !== 'Encode')
      ?? next.subtitleTracks.find((track) => track.index === index);
    if (!selected?.url) return;

    if (selected.format === 'ass' || selected.format === 'ssa') {
      // libass sizes its canvas from the element and aborts with "width or
      // height is 0" when it is constructed before the player has laid out.
      // That is the normal case here: this runs from attachMedia *before*
      // playMedia, and iOS attaches native HLS faster than the stage paints,
      // so every ASS track was dropped on the floor — invisibly, because the
      // onError below only clears the ref.
      await waitForLayout(el);
      if (!isCurrent()) return;
      const { default: SubtitlesOctopus } = await import('@jellyfin/libass-wasm');
      if (!isCurrent()) return;
      const videoStream = next.mediaSource.MediaStreams?.find((candidate) => candidate.Type === 'Video');
      assRef.current = new SubtitlesOctopus({
        video: el,
        subUrl: selected.url,
        workerUrl: '/libass/subtitles-octopus-worker.js',
        legacyWorkerUrl: '/libass/subtitles-octopus-worker-legacy.js',
        fallbackFont: '/libass/default.woff2',
        fonts: fontUrls(next),
        // Added to the video's time, so a delay is taken off it.
        timeOffset: ticksToSeconds(next.transcodingOffsetTicks) - subtitleOffsetRef.current,
        // libass disposes itself on its own error path, so this only has to
        // note that it cannot run here and re-request the stream: with ass/ssa
        // gone from the profile, Jellyfin burns the track into the picture and
        // the viewer gets subtitles instead of silence. Guarded on the flag so
        // one broken renderer cannot restart the stream repeatedly.
        onError: () => fallBackToBurnIn('worker error'),
        // The rest are jellyfin-web's settings verbatim (htmlVideoPlayer
        // `renderSsaAss`), which override every libass default. They matter
        // most on the typeset ASS this library is full of: the render caps keep
        // a 4K stream from rasterising at full resolution, the limits contain a
        // pathological subtitle file, and targetFps is what makes karaoke and
        // sign animations run at the video's own rate.
        renderMode: 'wasm-blend',
        dropAllAnimations: false,
        libassMemoryLimit: 40,
        libassGlyphLimit: 40,
        targetFps: videoStream?.ReferenceFrameRate || videoStream?.RealFrameRate || 24,
        prescaleFactor: 0.8,
        prescaleHeightLimit: 1080,
        maxRenderHeight: 2160,
        resizeVariation: 0.2,
        renderAhead: 90,
      });
      /**
       * Confirm it actually started, because failing quietly is its other mode.
       *
       * On an iPhone libass built its canvas and then never sized it — the
       * element kept the 300x150 default backing store and a zero CSS box, so
       * nothing was ever painted and `onError` was never called. The cause is
       * that libass sizes its canvas once, at `loadedmetadata`, and Safari's
       * native HLS reports a `videoWidth` of 0 then, filling it in by
       * `loadeddata`. So libass is asked to size itself again once the video
       * really has dimensions, and only a canvas still unsized well after that
       * is taken as a renderer that cannot run here.
       *
       * The clock waits for the same moment. Counted from construction it
       * condemned a working renderer whenever the stream was slow to deliver
       * its first frame.
       */
      assProbeRef.current?.();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const cancelWait = whenVideoHasDimensions(el, () => {
        assRef.current?.resize?.();
        timer = setTimeout(() => {
          assProbeRef.current = null;
          if (!assRef.current) return;
          const painted = Array.from(document.querySelectorAll('canvas'))
            .some((canvas) => canvas.getBoundingClientRect().width > 0);
          if (painted) return;
          // Unlike the error path, libass is still running here. Left attached
          // it sizes itself on the next stream and draws over the burned-in
          // picture.
          try { assRef.current.dispose?.(); } catch { /* already torn down */ }
          fallBackToBurnIn('canvas never sized');
        }, ASS_RENDER_PROBE_MS);
      });
      assProbeRef.current = () => {
        cancelWait();
        clearTimeout(timer);
      };
      return;
    }

    const track = document.createElement('track');
    track.kind = 'subtitles';
    track.label = selected.displayTitle;
    track.srclang = selected.language;
    track.src = selected.url;
    track.default = true;
    el.appendChild(track);
    const enable = () => {
      const textTrack = el.textTracks[0];
      if (!textTrack) return;
      textTrack.mode = 'showing';
      delayCues(textTrack, subtitleOffsetRef.current);
      // ::cue cannot move a cue box, so the vertical-position setting has to be
      // written onto the cues themselves — the same lever jellyfin-web uses.
      liftCueContainer(el, applyCueLine(textTrack, cueLineRef.current, obstructionRef.current, el.getBoundingClientRect().height));
    };
    track.addEventListener('load', enable);
    enable();
  }, [destroySubtitles, fallBackToBurnIn]);

  /**
   * Fail playback, checking first whether the member is simply no longer
   * connected.
   *
   * A media element error exposes no HTTP status, so a token revoked mid-stream
   * looks exactly like an unplayable file. The media proxy drops the stored
   * token when Jellyfin rejects it, so a disconnected answer here means
   * revocation and the member should get the gate, not a dead end. Only runs on
   * an actual failure, so the extra request costs nothing in the normal case.
   */
  // Where Retry should start: where the viewer was once the stream had played,
  // otherwise where the attempt was asked to start. Taken before any teardown.
  const noteRetryPosition = useCallback(() => {
    const last = lastRequestRef.current;
    if (!last) return;
    const current = streamRef.current;
    last.retryTicks = last.attached && reachedStartRef.current && current && current.item.Id === last.itemId
      ? positionToReport(mediaRef.current, current, true) || secondsToTicks(positionRef.current)
      : last.request.startTimeTicks;
    // The clock holds it too: a track change made from the error restarts from
    // the clock, and a failed stream's element may have last said zero. Only
    // when the player holds this title: a failed pick of another one leaves
    // the outgoing title playing, and its Stopped report falls back to the
    // clock, so it would be saved at the new title's resume point.
    if (last.retryTicks !== undefined && current?.item.Id === last.itemId) setPositionSeconds(ticksToSeconds(last.retryTicks));
  }, [setPositionSeconds]);

  // The Stopped report for a stream leaving the player, taken while the
  // element still holds its position.
  const stoppedReportFor = useCallback((outgoing: HelprrStreamInfo): Parameters<typeof report>[2] => ({
    positionTicks: positionToReport(mediaRef.current, outgoing, reachedStartRef.current)
      || secondsToTicks(positionRef.current),
    isPaused: true,
    volumeLevel: Math.round(volume * 100),
    isMuted: muted,
    playbackRate,
    audioStreamIndex: audioIndexRef.current,
    subtitleStreamIndex: subtitleIndexRef.current,
    repeatMode: repeatRef.current,
    shuffleMode: shuffledRef.current ? 'Shuffle' : 'Sorted',
    playbackStartTimeTicks: playbackStartRef.current,
    maxStreamingBitrate: maxBitrate || undefined,
  }), [maxBitrate, muted, playbackRate, volume]);

  /**
   * Note in the queue where a title was left. Its entries hold the resume
   * points from when it was made, so picking a title again started from there
   * and lost what had been watched since. Past 90% it starts over, Jellyfin's
   * own default for a finished title. Music has no place to go back to.
   */
  const noteQueuePlace = useCallback((left: HelprrStreamInfo, positionTicks: number) => {
    if (left.item.MediaType === 'Audio' || isLiveStream(left.item, left)) return;
    const runtime = left.mediaSource.RunTimeTicks || left.item.RunTimeTicks || 0;
    const finished = runtime > 0 && positionTicks >= runtime * 0.9;
    const note = (items: JellyfinItem[]) => items.map((entry) => (entry.Id === left.item.Id
      ? {
        ...entry,
        UserData: {
          ...entry.UserData,
          PlaybackPositionTicks: finished ? 0 : positionTicks,
          PlayedPercentage: finished || !runtime ? 0 : (positionTicks / runtime) * 100,
          Played: finished || Boolean(entry.UserData?.Played),
        } as JellyfinItem['UserData'],
      }
      : entry));
    queueRef.current = note(queueRef.current);
    orderRef.current = note(orderRef.current);
    setQueue(queueRef.current);
  }, []);

  /**
   * Retire the stream a terminal failure leaves on the player, returning the
   * Stopped report to send, if any.
   *
   * Only a title Jellyfin was told is playing gets one: a first start that
   * never played has nothing to end there, and its report would still write
   * the title's resume point. The report is sent under the announced session,
   * the one Jellyfin knows; after a failed restart that is not the fallback
   * stream on the player, whose encoder the caller releases separately. The
   * position is the failed stream's, taken before teardown. Either way the
   * stream is marked, so nothing reports it or releases its encoder again.
   */
  const retireFailedStream = useCallback((failed: HelprrStreamInfo): Parameters<typeof report>[2] | null => {
    if (failedStopRef.current === failed) return null;
    failedStopRef.current = failed;
    if (announcedRef.current?.item.Id !== failed.item.Id) return null;
    announcedRef.current = null;
    const stoppedReport = stoppedReportFor(failed);
    noteQueuePlace(failed, stoppedReport.positionTicks);
    return stoppedReport;
  }, [noteQueuePlace, stoppedReportFor]);

  const failPlayback = useCallback(async (fallbackMessage: string) => {
    // A run of skips still gathering would restart the stream it lands on and
    // clear this error.
    cancelPendingSkip();
    noteRetryPosition();
    const stillFailed = reserveStart(startTokenRef);
    // Jellyfin lists the title as playing, its position frozen, until it hears
    // Stopped; jellyfin-web sends one on a playback error too (playbackmanager.js
    // `onPlaybackError`). Taken before teardown, once the clock holds the
    // position Retry will use. Sent for the session Jellyfin was told is
    // playing (see `retireFailedStream`).
    const failed = streamRef.current;
    const announced = announcedRef.current;
    const stoppedReport = failed ? retireFailedStream(failed) : null;
    expansionRef.current?.abort();
    clearTimers();
    mediaRef.current?.pause();
    destroyPlayers();
    mediaRef.current?.removeAttribute('src');
    mediaRef.current?.load();
    // Report before cleanup, as Stop does.
    failureReleaseRef.current = (async () => {
      if (announced && stoppedReport) {
        await report('stopped', announced, stoppedReport, AbortSignal.timeout(10_000));
        void getQueryClient().invalidateQueries({ queryKey: ['jellyfin', 'catalog'] });
      }
      await releaseEncodings(failed, AbortSignal.timeout(10_000));
    })();
    setStatus('error');
    const connected = await fetch('/api/account/jellyfin/link')
      .then((res) => (res.ok ? res.json() : null))
      .then((body) => (typeof body?.connected === 'boolean' ? body.connected : null))
      .catch(() => null);

    if (!stillFailed()) return;
    if (connected === false) {
      setNeedsJellyfinConnect(true);
      setVideoExpanded(true);
      setError('Connect your Jellyfin account to watch.');
      return;
    }
    setError(fallbackMessage);
  }, [cancelPendingSkip, destroyPlayers, noteRetryPosition, releaseEncodings, retireFailedStream]);

  const attachMedia = useCallback(async (
    next: HelprrStreamInfo,
    requestedSubtitleIndex: number | null,
    isCurrent: () => boolean,
  ) => {
    if (!isCurrent()) return;
    const el = mediaRef.current;
    if (!el) throw new Error('Player is not ready');
    destroyPlayers(true);
    // A progressive transcode already begins at the requested position, so its
    // element starts at zero; seeking it there again ran it to its own end.
    const start = ticksToSeconds(next.startTimeTicks - next.transcodingOffsetTicks);
    const browser = detectBrowser();
    const isHls = next.mimeType.toLowerCase().includes('mpegurl') || next.mediaUrl.includes('.m3u8');
    const useNative = isHls && (canPlayNativeHls(el, browser) && (browser.iOS || (browser.safari && !canPlayHlsWithMse())));

    el.playsInline = true;
    el.setAttribute('webkit-playsinline', 'true');
    el.setAttribute('x-webkit-airplay', 'allow');
    el.crossOrigin = 'use-credentials';
    // Loading a source puts the speed back to the default, so the default has
    // to be the picked speed too. Not for music or a broadcast: neither has a
    // speed control to undo it with.
    const rate = next.item.MediaType === 'Audio' || isLiveStream(next.item, next) ? 1 : playbackRate;
    el.defaultPlaybackRate = rate;
    el.playbackRate = rate;
    el.volume = volume;
    el.muted = muted;

    if (isHls && !useNative && canPlayHlsWithMse()) {
      const Hls = (await import('hls.js')).default;
      if (!isCurrent()) return;
      if (Hls.isSupported()) {
        // "Auto" quality still negotiates against the profile's 120 Mbps
        // ceiling, so the effective bitrate — not the picker's 0 — decides
        // this. jellyfin-web caps the buffer at 6s above 25 Mbps because
        // browsers choke on huge fragments from hardware encoders
        // (htmlVideoPlayer/plugin.js, hls.js#876); keyed off the raw setting a
        // 4K transcode kept the 30s buffer that comment warns about.
        const ceiling = effectiveBitrate(maxBitrate, bandwidthRef.current.ceiling);
        const maxBufferLength = ceiling >= 25_000_000 ? 6 : 30;
        const hls = new Hls({
          startPosition: start || -1,
          manifestLoadingTimeOut: 20_000,
          maxBufferLength,
          maxMaxBufferLength: maxBufferLength,
          lowLatencyMode: false,
          // Keep the whole back buffer: the default 90s makes seeking back into
          // what was just watched re-download it. Both match jellyfin-web's
          // Hls.DefaultConfig overrides.
          backBufferLength: Infinity,
          // Pick the HDR rendition when the manifest offers one, or an HDR
          // transcode is silently watched in SDR.
          videoPreference: { preferHDR: true },
          xhrSetup(xhr) {
            xhr.withCredentials = true;
          },
        });
        // How many times a decode error has been nursed back. jellyfin-web
        // escalates recover -> swapAudioCodec+recover -> give up
        // (htmlMediaHelper.js `handleHlsJsMediaError`); recovering forever
        // leaves a genuinely broken stream spinning with no error on screen.
        let mediaErrorRecoveries = 0;
        hls.on(Hls.Events.ERROR, (_event, data) => {
          if (!isCurrent()) return;
          // The latest network error decides. A timeout can come from a reachable
          // but slow stream, which a transcode may help.
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
            unreachableRef.current = !data.response?.code && !String(data.details).endsWith('TimeOut');
          }
          // Checked before the fatal guard and before the retry below. hls.js
          // retries NETWORK_ERROR indefinitely, so any upstream refusal — a 409
          // for a revoked token, a 404 for an item the member lost access to, a
          // 500 from a dead transcode — would otherwise stall the stream
          // silently with no error ever reaching the media element. jellyfin-web
          // treats every response code at or above 400 as fatal here.
          if ((data.response?.code ?? 0) >= 400) {
            hls.stopLoad();
            void failPlayback('This title could not be played.');
            return;
          }
          if (!data.fatal) return;
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
            hls.startLoad();
            return;
          }
          if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
            mediaErrorRecoveries += 1;
            if (mediaErrorRecoveries === 1) {
              hls.recoverMediaError();
              return;
            }
            if (mediaErrorRecoveries === 2) {
              hls.swapAudioCodec();
              hls.recoverMediaError();
              return;
            }
          }
          el.dispatchEvent(new Event('error'));
        });
        hls.loadSource(next.mediaUrl);
        hls.attachMedia(el);
        hls.on(Hls.Events.FRAG_LOADED, (_event, data) => {
          if (!isCurrent()) return;
          unreachableRef.current = false;
          bandwidthRef.current.observe(data.frag.stats.loaded, data.frag.stats.loading.end - data.frag.stats.loading.start);
        });
        hlsRef.current = hls;
        // attachMedia swaps in a MediaSource URL asynchronously, so calling
        // play() straight after it races its own load. Waiting for the parsed
        // manifest is the point at which the element genuinely has a source.
        // The timeout is a backstop only: a manifest that never parses raises
        // ERROR above, which fails playback through the normal path.
        await new Promise<void>((resolve) => {
          const done = window.setTimeout(resolve, 10_000);
          hls.once(Hls.Events.MANIFEST_PARSED, () => {
            if (isCurrent()) unreachableRef.current = false;
            window.clearTimeout(done);
            resolve();
          });
        });
      } else {
        el.src = next.mediaUrl;
      }
    } else {
      el.src = next.mediaUrl;
      loadStartRef.current = start;
      if (start > 0) {
        const applyStart = () => {
          if (!isCurrent()) return;
          const at = loadStartRef.current;
          if (Number.isFinite(el.duration) && at < el.duration) {
            el.currentTime = at;
            // Where the viewer is now, a seek to 0 before metadata included: the
            // clock and Stop's report no longer read the start the stream was
            // opened at (only a reading above 0 counted before). Not if the
            // browser dropped the seek (nothing seekable yet).
            if (el.currentTime === at) reachedStartRef.current = true;
          }
        };
        el.addEventListener('loadedmetadata', applyStart, { once: true });
        if (!isHls) el.currentTime = start;
      }
    }

    // Stop or a newer start can retire this attachment while HLS, layout, or
    // the subtitle engine is loading. It must not resume the shared element.
    if (!isCurrent()) return;
    // The new source is on the element: its first frame replaces the one held.
    // On Safari's own HLS only one after Play: paused, it shows nothing of the
    // new stream, even once it reports a frame.
    const held = frameHoldRef.current;
    if (held) {
      held.cancel?.();
      held.cancel = whenFramePresented(el, () => { if (frameHoldRef.current === held) releaseFrameHold(); }, { afterPlay: useNative });
    }
    await applySubtitleTrack(next, requestedSubtitleIndex ?? next.mediaSource.DefaultSubtitleStreamIndex ?? null, isCurrent);
    if (!isCurrent()) return;

    // Read now, not at the start: a pause or play pressed while this attached
    // is what the viewer wants.
    return playMedia(el, isCurrent, undefined, pausedIntentRef.current ? (useNative ? PAUSED_START.native : PAUSED_START.buffered) : null);
  }, [applySubtitleTrack, destroyPlayers, failPlayback, maxBitrate, muted, playbackRate, releaseFrameHold, volume]);

  const startItem = useCallback(async (nextItem: JellyfinItem, options: PlayOptions = {}, owner?: () => boolean, releasedSession?: string) => {
    if (!owner) expansionRef.current?.abort();
    const stillCurrent = owner ?? reserveStart(startTokenRef);
    const superseded = () => !stillCurrent();
    clearTimers();
    /**
     * The encoder the outgoing item is holding.
     *
     * Jellyfin keeps a transcode alive for its idle timeout after the client
     * stops reading it, so every switch that did not go through restartWith or
     * seek — next, previous, and now every pick from the queue panel — left one
     * running on the server. With an episode list in the player that is a click
     * away rather than a rarity, so it is released here, once the replacement
     * has actually been granted.
     */
    const outgoingStream = streamRef.current;
    const outgoingSession = outgoingStream?.playSessionId;
    const outgoingWasAudio = streamRef.current?.item.MediaType === 'Audio';
    // Track/quality/seek recovery may already have released this session.
    // Carry that fact through this attempt instead of posting cleanup twice.
    // Latched before anything is awaited, so a second change arriving mid-attach
    // reads the viewer's intent and not the element `attachMedia` has just
    // played. Absent for a fresh start — picking a title means playing it.
    pausedIntentRef.current = Boolean(options.startPaused);
    // The next video in a queue opens the stage, as `playItems` does for a fresh
    // pick. Now, and not once its stream is there: that undid a Minimize pressed
    // while it loaded, and opened a minimized player again when a quality change
    // or a recovery restarted the same title.
    const freshPick = owner !== undefined && owner === freshPickRef.current;
    if (nextItem.MediaType !== 'Audio' && !freshPick && lastRequestRef.current?.itemId !== nextItem.Id) setVideoExpanded(true);
    unreachableRef.current = false;
    setStatus('loading');
    setError(null);
    setNeedsJellyfinConnect(false);
    playbackStartRef.current = Date.now() * 10_000;
    const resumeTicks = options.startTimeTicks
      ?? nextItem.UserData?.PlaybackPositionTicks
      ?? 0;
    const choice = options.maxStreamingBitrate ?? maxBitrate;
    // Automatic measures the link before a video it starts fresh (the first,
    // or one picked once that measurement is old); see `probeBandwidth`. Never
    // for a restart of the title on the player — a seek, a track or quality
    // change, a fallback to a transcode: those keep what the stream has
    // learned, and must not wait on a test. Music needs no measuring, and an
    // explicit choice is the viewer's. On Next the test can share the link with
    // the outgoing stream still buffering and read it low; by design, as the
    // new stream's own transfers raise the ceiling again (`observe`).
    const freshTitle = !releasedSession && streamRef.current?.item.Id !== nextItem.Id;
    if (choice === 0 && freshTitle && nextItem.MediaType !== 'Audio' && bandwidthRef.current.needsProbe()) {
      await measureLink();
      if (superseded()) return;
    }
    const ceiling = effectiveBitrate(choice, bandwidthRef.current.ceiling);
    setEffectiveMaxBitrate(ceiling);
    const request: PlayOptions = {
      startTimeTicks: resumeTicks,
      audioStreamIndex: options.audioStreamIndex,
      subtitleStreamIndex: options.subtitleStreamIndex,
      // Only meaningful alongside a track index, and only correct while the
      // item is unchanged — a source id from the outgoing item would ask
      // Jellyfin for a source this one does not have. A track picked on the
      // title's page is one of its first file's: without the id Jellyfin
      // ignored the pick, and the player showed it as playing all the same.
      mediaSourceId: options.mediaSourceId
        ?? (options.audioStreamIndex != null || options.subtitleStreamIndex != null ? nextItem.MediaSources?.[0]?.Id : undefined),
      maxStreamingBitrate: ceiling,
      enableDirectPlay: options.enableDirectPlay,
      enableDirectStream: options.enableDirectStream,
      // Read from the ref rather than the caller, so every start honours it —
      // a later episode must not retry a renderer already known to be broken.
      enableSsaRender: !assRenderBrokenRef.current,
    };
    const attempt = { itemId: nextItem.Id, request, attached: false, token: startTokenRef.current };
    lastRequestRef.current = attempt;
    try {
      // Retry on a channel whose source died opens a new stream under the old
      // one's id, which the failed one's close, still on its way, would end.
      if (nextItem.Type === 'TvChannel') {
        await failureReleaseRef.current;
        if (superseded()) return;
      }
      const nextStream = await fetchStream(nextItem.Id, request);
      if (superseded()) {
        // This attempt lost the race, so nothing will ever read the session it
        // was just granted. Hand it back rather than leaving it to time out.
        // The outgoing one is left to whatever superseded this — Stop or a
        // newer start — which releases it itself.
        void releaseEncodings(nextStream);
        return;
      }
      // Another item replaces the one playing (Next, Previous, a queue pick).
      // Jellyfin still lists it as playing on this device and only records its
      // final position, and marks it played, from a Stopped report, which Stop
      // sends and a switch did not. jellyfin-web reports it the same way.
      const outgoing = streamRef.current && streamRef.current.item.Id !== nextItem.Id ? streamRef.current : null;
      // Unless a failure has already reported it.
      const outgoingReport = outgoing && failedStopRef.current !== outgoing ? stoppedReportFor(outgoing) : null;
      if (outgoing && outgoingReport) noteQueuePlace(outgoing, outgoingReport.positionTicks);
      if (outgoing) announcedRef.current = null;
      const releaseOutgoing = Boolean(outgoingSession && outgoingSession !== releasedSession && outgoingSession !== nextStream.playSessionId);
      // Fire and forget: the viewer is waiting on the new stream, not on the
      // old one being tidied up. Report first, as Stop does.
      void (async () => {
        if (outgoing && outgoingReport) {
          await report('stopped', outgoing, outgoingReport, AbortSignal.timeout(10_000));
          void getQueryClient().invalidateQueries({ queryKey: ['jellyfin', 'catalog'] });
        }
        if (releaseOutgoing) await releaseEncodings(outgoingStream);
      })();
      // A restart of the title on screen at the same moment (a track or
      // quality change) keeps its picture up until the new stream has one. A
      // hold still waiting on a stream that has not shown a frame (a change
      // made while the last one was loading, or while paused on Safari's own
      // HLS) stays, since the element has nothing newer to draw; once the
      // stream plays, a change takes a fresh frame. A seek's frame would show
      // the old moment under the new time, and another title starts from black.
      const outgoingEl = mediaRef.current;
      const samePlace = streamRef.current?.item.Id === nextItem.Id && outgoingEl
        && Math.abs(ticksToSeconds(resumeTicks - streamRef.current.transcodingOffsetTicks) - outgoingEl.currentTime) < 2;
      if (samePlace && outgoingEl) {
        if (frameHoldRef.current && !outgoingEl.paused && outgoingEl.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) releaseFrameHold();
        if (!frameHoldRef.current) {
          const hold = holdFrame(outgoingEl);
          if (hold) frameHoldRef.current = { hold };
        }
      } else {
        releaseFrameHold();
      }
      streamRef.current = nextStream;
      attempt.attached = true;
      // The replacement element starts at zero until it seeks itself into place.
      // Reset here and not before the request: until this line the outgoing
      // stream is still the one a stop or a progress report describes, and its
      // element holds a real position.
      reachedStartRef.current = false;
      setStream(nextStream);
      // A remote viewer's stream is capped by Jellyfin's Internet limit.
      if (nextStream.bitrateCap && nextStream.bitrateCap < ceiling) setEffectiveMaxBitrate(nextStream.bitrateCap);
      // What the viewer asked for wins over what came back. Jellyfin returns
      // the *file's* defaults in DefaultAudioStreamIndex/DefaultSubtitleStreamIndex
      // rather than echoing the request, so reading the response back here was
      // what reverted a chosen audio track — and then fed the stale index into
      // the next restart. jellyfin-web stores the requested index the same way
      // (playbackmanager.js `changeStream`).
      const chosenAudio = request.audioStreamIndex ?? nextStream.mediaSource.DefaultAudioStreamIndex ?? null;
      const chosenSubtitle = request.subtitleStreamIndex ?? nextStream.mediaSource.DefaultSubtitleStreamIndex ?? null;
      audioIndexRef.current = chosenAudio;
      subtitleIndexRef.current = chosenSubtitle;
      setAudioStreamIndex(chosenAudio);
      setSubtitleStreamIndex(chosenSubtitle);
      setDurationSeconds(ticksToSeconds(nextStream.mediaSource.RunTimeTicks || nextItem.RunTimeTicks));
      // A fresh pick of music starts in the mini player. Otherwise a track after
      // a track keeps the player the way the listener left it: this runs for
      // every track change and every restart, so collapsing here shut an expanded
      // player on each one.
      if (nextItem.MediaType === 'Audio') setVideoExpanded((expanded) => !freshPick && outgoingWasAudio && expanded);
      const ready = await attachMedia(nextStream, chosenSubtitle, stillCurrent);
      if (superseded()) return;
      // Autoplay rejection is a paused session, not a failed codec. Preserve
      // session initialization so a later user Play can report progress.
      if (!ready) pausedIntentRef.current = true;
      const startPaused = pausedIntentRef.current;
      // Restoring a paused restart. The element's own `pause` handler sets the
      // status too, so the setStatus below has to agree with this rather than
      // overwrite it back to playing.
      if (startPaused) mediaRef.current?.pause();
      announcedRef.current = nextStream;
      reportedPauseRef.current = { stream: nextStream, paused: startPaused };
      const started = report('playing', nextStream, {
        positionTicks: (mediaRef.current?.currentTime
          ? secondsToTicks(mediaRef.current.currentTime) + nextStream.transcodingOffsetTicks
          : 0) || resumeTicks,
        isPaused: startPaused,
        volumeLevel: Math.round(volume * 100),
        isMuted: muted,
        playbackRate,
        audioStreamIndex: chosenAudio,
        subtitleStreamIndex: chosenSubtitle,
        repeatMode: repeatRef.current,
        shuffleMode: shuffledRef.current ? 'Shuffle' : 'Sorted',
        playbackStartTimeTicks: playbackStartRef.current,
        maxStreamingBitrate: maxBitrate || undefined,
      });
      reportChainRef.current = started.catch(() => undefined);
      await started;
      if (superseded()) return;
      // Play pressed during a paused start: the start is ready without loading
      // (play-media.ts), so the element may have nothing to play yet. "Loading"
      // until it does (its `playing` event), bounded by the Play limit.
      setStatus(pausedIntentRef.current ? 'paused' : (mediaRef.current?.readyState ?? 4) >= 3 ? 'playing' : 'loading');
      fetch(`/api/jellyfin/catalog/items/${nextItem.Id}?expand=segments`)
        .then((res) => res.ok ? res.json() : null)
        .then((data: { segments?: MediaSegment[] } | null) => { if (stillCurrent()) setSegments(data?.segments ?? []); })
        .catch(() => { if (stillCurrent()) setSegments([]); });
    } catch (cause) {
      // A newer attempt owns the player now; this one's failure is not the
      // viewer's problem and must not replace what is actually on screen.
      if (superseded()) return;
      noteRetryPosition();
      const message = startFailureMessage(cause, 'This title could not be played.');
      const connectRequired = cause instanceof JellyfinConnectRequiredError;
      if (connectRequired) {
        setNeedsJellyfinConnect(true);
        setError(message);
        // The stage only expands on the success path, so a gated attempt would
        // otherwise leave the form crammed into the mini player. Expand for
        // audio too — a blocking gate the member cannot reach is a dead end,
        // and the retry resets this to whatever the media type wants.
        setVideoExpanded(true);
      }
      // The stream could not be reached at all: network errors with no HTTP
      // status and no data, or no answer to the request for one. A transcode
      // would fail the same way, after another full wait, so say so now.
      const unreachable = cause instanceof StreamUnreachableError
        || (unreachableRef.current && (mediaRef.current?.readyState ?? 0) === HTMLMediaElement.HAVE_NOTHING);
      // A channel Jellyfin would not open: asking again asks the same tuner, and
      // Jellyfin opens one channel at a time, so everyone else waits for it too.
      const tunerFailed = nextItem.Type === 'TvChannel' && !attempt.attached;
      const canRetryDirect = !connectRequired && !unreachable && !tunerFailed && options.enableDirectPlay !== false;
      if (canRetryDirect) {
        attempt.attached = false;
        clearTimers();
        setStatus('loading');
        const failing = streamRef.current;
        retryingRef.current = failing;
        // Release whatever the failed attempt opened, or Jellyfin is left with
        // an orphaned transcode for the lifetime of its idle timeout.
        const failedSession = failing?.playSessionId;
        try {
          await releaseEncodings(failing, AbortSignal.timeout(10_000));
          if (superseded()) return;
          await startItem(nextItem, {
            ...request,
            enableDirectPlay: false,
            enableDirectStream: false,
            startPaused: pausedIntentRef.current,
          }, stillCurrent, failedSession);
          return;
        } finally {
          if (retryingRef.current === failing) retryingRef.current = null;
        }
      }
      // The stream on the player: the item this one was replacing, which the
      // failure leaves the player without, or this item's own, kept for Retry
      // when its restart fails. Jellyfin still lists it as playing on this
      // device, so it gets the Stopped report Stop would have sent, from a
      // snapshot taken before the element is torn down. jellyfin-web reports a
      // playback error the same way (playbackmanager.js `onPlaybackError`).
      const onPlayer = streamRef.current;
      const replaced = onPlayer && onPlayer.item.Id !== nextItem.Id ? onPlayer : null;
      const announced = announcedRef.current;
      const stoppedReport = onPlayer ? retireFailedStream(onPlayer) : null;
      // As in `failPlayback`: a gathering run of skips would restart this.
      cancelPendingSkip();
      // A visible terminal error must also end media work. Leaving hls.js
      // attached lets its network recovery keep requesting segments forever.
      // Retire callbacks before destruction so late loader events cannot retry.
      startTokenRef.current += 1;
      expansionRef.current?.abort();
      clearTimers();
      mediaRef.current?.pause();
      destroyPlayers();
      mediaRef.current?.removeAttribute('src');
      mediaRef.current?.load();
      const failedStream = streamRef.current;
      // Report before cleanup, as Stop does.
      failureReleaseRef.current = (async () => {
        if (announced && stoppedReport) {
          await report('stopped', announced, stoppedReport, AbortSignal.timeout(10_000));
          void getQueryClient().invalidateQueries({ queryKey: ['jellyfin', 'catalog'] });
        }
        await releaseEncodings(failedStream, AbortSignal.timeout(10_000));
      })();
      // Nothing was granted for this item, so the stream still on the player is
      // the one it was meant to replace, torn down just above. Left there, its
      // clock sits under this item's error, Play resumes it and Stop reports it.
      // A restart of the same item keeps its stream, and with it its position.
      if (replaced) {
        streamRef.current = null;
        setStream(null);
        setSegments([]);
        setPositionSeconds(0);
        setDurationSeconds(0);
      }
      setStatus('error');
      setError(unreachable ? "The stream couldn't be reached. Check the connection and try again." : message);
    }
  }, [attachMedia, cancelPendingSkip, destroyPlayers, maxBitrate, measureLink, muted, noteQueuePlace, noteRetryPosition, playbackRate, releaseEncodings, releaseFrameHold, retireFailedStream, setPositionSeconds, stoppedReportFor, volume]);

  const playItems = useCallback(async (items: JellyfinItem[], startIndex = 0, options?: PlayOptions) => {
    // Starting a title, even the same one again, ends a gathering run of skips.
    cancelPendingSkip();
    if (!items.length) return;
    expansionRef.current?.abort();
    const controller = new AbortController();
    expansionRef.current = controller;
    const owns = reserveStart(startTokenRef);
    const stillCurrent = () => owns() && !controller.signal.aborted;
    freshPickRef.current = stillCurrent;
    const wanted = Math.min(Math.max(0, startIndex), items.length - 1);
    // The queue is replaced, so additions still being looked up for the old one
    // go with it; see `addToQueue`.
    queueEpochRef.current += 1;
    queueAdditionsRef.current = Promise.resolve();
    queueAddedRef.current = [];
    // Anything queued while this Play is still expanding goes after what it
    // expands to. Assigning the expansion alone dropped it.
    const withAdded = (list: JellyfinItem[]) => (
      queueAddedRef.current.length ? [...list, ...queueAddedRef.current] : list
    );
    // A tap owns the player immediately, including while a container expands.
    queueRef.current = items;
    indexRef.current = wanted;
    setQueue(items);
    setIndex(wanted);
    setStatus('loading');
    setError(null);
    setNeedsJellyfinConnect(false);
    setVideoExpanded(items[wanted].MediaType !== 'Audio');
    window.dispatchEvent(new CustomEvent('helprr-performance', { detail: 'play-preparing' }));
    // Shuffle belongs to the queue it was turned on for: left on for this one,
    // Play started a random title instead of the picked one. jellyfin-web puts
    // a new queue back in order the same way.
    const shouldShuffle = options?.shuffle === true;
    shuffledRef.current = shouldShuffle;
    setShuffled(shouldShuffle);
    // A playlist kept as music can still open with a film.
    const startFirst = (item: JellyfinItem) => {
      if (items[wanted].MediaType === 'Audio' && item.MediaType !== 'Audio') setVideoExpanded(true);
      return startItem(item, options, stillCurrent);
    };
    let started: Promise<void> | undefined;
    try {
      const resolved: Playable[] = new Array(items.length);
      // A concrete episode can start before its whole-show queue is fetched.
      const picked = items[wanted];
      const concrete = !picked.IsFolder && ['Episode', 'Movie', 'Audio', 'Video', 'Book'].includes(picked.Type ?? '');
      const selected = concrete && !shouldShuffle ? { items: [picked], startIndex: 0 } : await resolvePlayable(picked, controller.signal, !shouldShuffle);
      if (!stillCurrent()) return;
      resolved[wanted] = selected;
      if (!shouldShuffle && selected.items.length) {
        queueRef.current = withAdded(selected.items);
        indexRef.current = selected.startIndex;
        setQueue(queueRef.current);
        setIndex(selected.startIndex);
        started = startFirst(selected.items[selected.startIndex]);
      }
      const pending = items.map((_, index) => index).filter((index) => index !== wanted || (concrete && picked.Type === 'Episode'));
      let cursor = 0;
      await Promise.all(Array.from({ length: Math.min(3, pending.length) }, async () => {
        while (cursor < pending.length && stillCurrent()) {
          const index = pending[cursor++];
          resolved[index] = await resolvePlayable(items[index], controller.signal);
        }
      }));
      if (!stillCurrent()) return;
      const { items: flat, index: queueIndex } = flattenPlayables(resolved, wanted);
      orderRef.current = withAdded(flat);
      const nextQueue = withAdded(shouldShuffle ? shuffleInPlace(flat) : flat);
      indexRef.current = shouldShuffle ? 0 : queueIndex;
      queueRef.current = nextQueue;
      setQueue(nextQueue);
      setIndex(indexRef.current);
      if (shouldShuffle && nextQueue.length) await startFirst(nextQueue[0]);
      else await started;
    } catch (cause) {
      if (!stillCurrent()) return;
      // Optional queue expansion cannot fail media that already started.
      if (started) { await started; return; }
      // No startItem owns this failure. Retire the outgoing stream here too,
      // taking its final position before detaching the element.
      const outgoing = streamRef.current;
      const stoppedReport: Parameters<typeof report>[2] | null = outgoing && failedStopRef.current !== outgoing ? {
        positionTicks: positionToReport(mediaRef.current, outgoing, reachedStartRef.current)
          || secondsToTicks(positionRef.current),
        isPaused: true,
        volumeLevel: Math.round(volume * 100),
        isMuted: muted,
        playbackRate,
        audioStreamIndex: audioIndexRef.current,
        subtitleStreamIndex: subtitleIndexRef.current,
        repeatMode: repeatRef.current,
        shuffleMode: shuffledRef.current ? 'Shuffle' : 'Sorted',
        playbackStartTimeTicks: playbackStartRef.current,
        maxStreamingBitrate: maxBitrate || undefined,
      } : null;
      announcedRef.current = null;
      startTokenRef.current += 1;
      controller.abort();
      clearTimers();
      mediaRef.current?.pause();
      destroyPlayers();
      mediaRef.current?.removeAttribute('src');
      mediaRef.current?.load();
      streamRef.current = null;
      setStream(null);
      setSegments([]);
      setPositionSeconds(0);
      setDurationSeconds(0);
      void (async () => {
        if (outgoing && stoppedReport) {
          await report('stopped', outgoing, stoppedReport, AbortSignal.timeout(10_000));
          void getQueryClient().invalidateQueries({ queryKey: ['jellyfin', 'catalog'] });
          await releaseEncodings(outgoing, AbortSignal.timeout(10_000));
        }
      })();
      setStatus('error');
      setError(startFailureMessage(cause, 'Unable to prepare playback'));
    }
  }, [cancelPendingSkip, destroyPlayers, maxBitrate, muted, playbackRate, releaseEncodings, setPositionSeconds, startItem, volume]);

  const playItem = useCallback(async (next: JellyfinItem, options?: PlayOptions) => {
    // Starting a title, even the same one again, ends a gathering run of skips.
    cancelPendingSkip();
    await playItems([next], 0, options);
  }, [cancelPendingSkip, playItems]);

  const addToQueue = useCallback((items: JellyfinItem[]) => {
    const epoch = queueEpochRef.current;
    // Looked up at once, appended in the order asked for: a film queued after
    // an album must not land ahead of it because it needed no lookup. A lookup
    // that fails, or is still unanswered after the timeout, adds nothing; it
    // must not hold up what was queued after it.
    const lookup = new AbortController();
    const timer = setTimeout(() => lookup.abort(), QUEUE_LOOKUP_TIMEOUT_MS);
    const lookups = Promise.all(
      items.map((item) => queueableItems(item, lookup.signal).catch((): JellyfinItem[] => [])),
    ).finally(() => clearTimeout(timer));
    const appended = queueAdditionsRef.current.then(async () => {
      const added = (await lookups).flat();
      if (added.length === 0) return;
      // The queue it was meant for is gone: Stop cleared it, or a Play replaced
      // it. Appending now would bring back the player the viewer closed, or
      // land in whatever they started instead.
      if (epoch !== queueEpochRef.current) return;
      // Appended to the queue as it is by now, and remembered: a Play still
      // expanding its container assigns the queue again when that lands, and
      // puts these back after it.
      queueAddedRef.current = [...queueAddedRef.current, ...added];
      const next = [...queueRef.current, ...added];
      queueRef.current = next;
      // Shuffle rebuilds the queue from this order, so it has to hold them too.
      if (orderRef.current.length) orderRef.current = [...orderRef.current, ...added];
      setQueue(next);
    });
    queueAdditionsRef.current = appended;
    return appended;
  }, []);

  const stop = useCallback(async () => {
    cancelPendingSkip();
    // Retire any start still in flight, or it will finish into a player the
    // viewer has already closed.
    startTokenRef.current += 1;
    expansionRef.current?.abort();
    probeRef.current?.controller.abort();
    probeRef.current = null;
    pausedIntentRef.current = false;
    clearTimers();
    const current = streamRef.current;
    const el = mediaRef.current;
    // Capture the outgoing report before detaching/resetting the media element.
    // Everything after the local reset must use this snapshot, never live refs:
    // another item can start while the old session's requests are outstanding.
    // A stream that failed for good has been reported and released already.
    const stoppedReport: Parameters<typeof report>[2] | null = current && failedStopRef.current !== current ? {
      positionTicks: positionToReport(el, current, reachedStartRef.current)
        || secondsToTicks(positionRef.current),
      isPaused: true,
      volumeLevel: Math.round(volume * 100),
      isMuted: muted,
      playbackRate,
      audioStreamIndex: audioIndexRef.current,
      subtitleStreamIndex: subtitleIndexRef.current,
      repeatMode: repeatRef.current,
      shuffleMode: shuffledRef.current ? 'Shuffle' : 'Sorted',
      playbackStartTimeTicks: playbackStartRef.current,
      maxStreamingBitrate: maxBitrate || undefined,
    } : null;
    streamRef.current = null;
    failedStopRef.current = null;
    announcedRef.current = null;
    el?.pause();
    destroyPlayers();
    if (el) {
      el.removeAttribute('src');
      el.load();
    }
    setStream(null);
    setStatus('idle');
    setVideoExpanded(false);
    setQueueOpen(false);
    setSegments([]);
    setError(null);
    setNeedsJellyfinConnect(false);
    // Clear the queue too. `item` is derived from it, and anything keyed off a
    // non-null `item` (player chrome, the now-playing bar, key handling) would
    // otherwise stay armed indefinitely after the user stopped playback.
    queueRef.current = [];
    orderRef.current = [];
    // Additions still being looked up were for this queue. Later ones must not
    // wait behind them either.
    queueEpochRef.current += 1;
    queueAdditionsRef.current = Promise.resolve();
    queueAddedRef.current = [];
    indexRef.current = 0;
    audioIndexRef.current = null;
    subtitleIndexRef.current = null;
    setAudioStreamIndex(null);
    setSubtitleStreamIndex(null);
    setQueue([]);
    setIndex(0);
    setPositionSeconds(0);
    setDurationSeconds(0);

    window.dispatchEvent(new CustomEvent('helprr-performance', { detail: 'stop-local' }));

    // Local Stop is complete. Preserve report-before-cleanup ordering, while
    // bounding each best-effort request so a stalled report cannot indefinitely
    // prevent the encoding cleanup from being attempted.
    if (current && stoppedReport) {
      await report('stopped', current, stoppedReport, AbortSignal.timeout(10_000));
      // Server catalog invalidation happens in the stopped handler. Refetch
      // after it finishes so detail expansions cannot overwrite fresh UserData
      // with their old resume point. Keep this off the local Stop critical path.
      void getQueryClient().invalidateQueries({ queryKey: ['jellyfin', 'catalog'] });
      await releaseEncodings(current, AbortSignal.timeout(10_000));
    }
  }, [cancelPendingSkip, destroyPlayers, maxBitrate, muted, playbackRate, releaseEncodings, setPositionSeconds, volume]);

  // Play on a stream that has loaded nothing: fail it if it is still loading
  // nothing after PLAY_LOAD_LIMIT_MS. `playing` and a pause clear it.
  // `stalledLive`: the same for a broadcast that played and then ran dry, but not
  // while it is this device that is offline, which hls.js recovers from.
  const armPlayDeadline = useCallback((stalledLive = false) => {
    clearPlayDeadline(playDeadlineRef);
    const el = mediaRef.current;
    const session = streamRef.current?.playSessionId;
    // No stream (a lock-screen Play after Stop) or one without a session id:
    // nothing to fail, and an undefined or empty id would match the next.
    if (!el || el.readyState >= 3 || !session) return;
    // A lock-screen Play on the old stream after another title was picked: that
    // start owns the player, not this stream.
    if (lastRequestRef.current?.token !== startTokenRef.current) return;
    // A newer title picked meanwhile owns the player while its stream is still
    // being prepared (streamRef is still this one): failing then would cancel it.
    const token = startTokenRef.current;
    const check = () => {
      playDeadlineRef.current = null;
      const media = mediaRef.current;
      if (media && !media.paused && media.readyState < 3
        && startTokenRef.current === token && streamRef.current?.playSessionId === session) {
        if (stalledLive && unreachableRef.current) {
          playDeadlineRef.current = setTimeout(check, PLAY_LOAD_LIMIT_MS);
          return;
        }
        void failPlayback(stalledLive
          ? CHANNEL_STOPPED
          : 'Playback did not start. Try again or choose another quality.');
      }
    };
    playDeadlineRef.current = setTimeout(check, PLAY_LOAD_LIMIT_MS);
  }, [failPlayback]);
  const armPlayDeadlineRef = useRef(armPlayDeadline);
  useEffect(() => { armPlayDeadlineRef.current = armPlayDeadline; }, [armPlayDeadline]);
  // Not in clearTimers: that runs on every status change, Play's own "loading"
  // included. A Stop, another title or a restart changes the session, which
  // the deadline checks; only unmounting has to clear it.
  useEffect(() => () => clearPlayDeadline(playDeadlineRef), []);

  const togglePause = useCallback(() => {
    const el = mediaRef.current;
    if (!el || !streamRef.current || lastRequestRef.current?.token !== startTokenRef.current) return;
    if (el.paused) {
      pausedIntentRef.current = false;
      void el.play();
      setStatus(el.readyState >= 3 ? 'playing' : 'loading');
      armPlayDeadlineRef.current();
    } else {
      pausedIntentRef.current = true;
      el.pause();
      setStatus('paused');
    }
  }, []);

  const playQueueIndex = useCallback(async (nextIndex: number) => {
    // The row already playing: starting it again would go back to its old place.
    const playing = streamRef.current;
    if (playing && nextIndex === indexRef.current && playing.item.Id === queueRef.current[nextIndex]?.Id
      && failedStopRef.current !== playing) {
      if (mediaRef.current?.paused) togglePause();
      return;
    }
    // Still on the player while another title's start is in flight: this row may
    // be the way back to it.
    if (playing && failedStopRef.current !== playing) noteQueuePlace(playing, stoppedReportFor(playing).positionTicks);
    // Starting a title, even the same one again, ends a gathering run of skips.
    cancelPendingSkip();
    const nextItem = queueRef.current[nextIndex];
    if (!nextItem) return;
    indexRef.current = nextIndex;
    setIndex(nextIndex);
    // No explicit startTimeTicks, so startItem falls back to the episode's own
    // resume position. Forcing 0 meant picking a half-watched episode out of
    // the panel restarted it, which is not what any episode row in the rest of
    // the app does.
    await startItem(nextItem);
  }, [cancelPendingSkip, noteQueuePlace, startItem, stoppedReportFor, togglePause]);

  const seek = useCallback((seconds: number) => {
    cancelPendingSkip();
    const el = mediaRef.current;
    const current = streamRef.current;
    if (!el || !current) return;
    // A broadcast has no position to move to. Refusing here covers every way
    // in: the skips, Previous, the keyboard and the lock-screen controls.
    if (isLiveStream(current.item, current)) return;
    // Another item's start is in flight and owns the player (see
    // `restartWith`). Until its stream arrives the element and the clock are
    // the outgoing item's: a restart would take that claim and ask for the
    // incoming item at this position with the outgoing item's source id, and a
    // plain seek would move a title the viewer has already left.
    if (current.item.Id !== queueRef.current[indexRef.current]?.Id) return;
    if (isProgressiveTranscode(current)) {
      // The outgoing stream's clock is ignored from here until the new one
      // plays, so the position has to move now: a skip pressed meanwhile
      // counts from it, and +10 +10 lands at +20 rather than +10.
      setPositionSeconds(seconds);
      void (async () => {
        const stillCurrent = reserveStart(startTokenRef);
        clearTimers();
        await releaseEncodings(current);
        // Dragged again while the stop was in flight: the later seek wins.
        if (!stillCurrent()) return;
        const nextItem = queueRef.current[indexRef.current];
        if (!nextItem) return;
        await startItem(nextItem, {
          startTimeTicks: secondsToTicks(seconds),
          audioStreamIndex: audioIndexRef.current,
          subtitleStreamIndex: subtitleIndexRef.current,
          mediaSourceId: current.mediaSource.Id,
          maxStreamingBitrate: maxBitrate,
          // A seek is not a request to play: a paused title stays paused.
          startPaused: pausedIntentRef.current,
        }, stillCurrent, current.playSessionId);
      })();
      return;
    }
    // The held frame is of where the viewer was, not where they are going.
    releaseFrameHold();
    if (el.readyState === HTMLMediaElement.HAVE_NOTHING) loadStartRef.current = seconds;
    el.currentTime = seconds;
    setPositionSeconds(seconds);
  }, [cancelPendingSkip, maxBitrate, releaseEncodings, releaseFrameHold, setPositionSeconds, startItem]);

  const skip = useCallback((deltaSeconds: number) => {
    const current = streamRef.current;
    const itemId = current?.item.Id;
    // Another title's start owns the player (see `seek`): the clock is still
    // the outgoing title's, so there is nothing to skip inside.
    if (current && itemId !== queueRef.current[indexRef.current]?.Id) return;
    const pending = pendingSkipRef.current;
    cancelPendingSkip();
    // Compared by title, not stream: a run's own restart attaches a new
    // session, and a skip pressed while it lands still counts from the run.
    const from = pending && pending.itemId === itemId ? pending.target : positionRef.current;
    const target = Math.max(0, from + deltaSeconds);
    if (!current || !isProgressiveTranscode(current) || isLiveStream(current.item, current)) {
      seek(target);
      return;
    }
    setPositionSeconds(target);
    pendingSkipRef.current = {
      target,
      itemId,
      timer: setTimeout(() => {
        pendingSkipRef.current = null;
        // Stopped, or another title started, while the run was gathering.
        if (streamRef.current?.item.Id !== itemId) return;
        seek(target);
      }, SKIP_BURST_MS),
    };
  }, [cancelPendingSkip, seek, setPositionSeconds]);

  const next = useCallback(async () => {
    // Starting a title, even the same one again, ends a gathering run of skips.
    cancelPendingSkip();
    const list = queueRef.current;
    const currentIndex = indexRef.current;
    // A title followed by itself: `startItem` reports Stopped only when another
    // one takes over, and without it Jellyfin never counts this play.
    const following = repeat === 'RepeatOne' ? list[currentIndex] : list[currentIndex + 1] ?? (repeat === 'RepeatAll' ? list[0] : undefined);
    const ended = streamRef.current;
    const endedReport = ended && following?.Id === ended.item.Id ? retireFailedStream(ended) : null;
    if (ended && endedReport) {
      // Retired, so whatever ends this restart does not report the play again
      // or release its session, which is done here, after the report as in Stop.
      void report('stopped', ended, endedReport, AbortSignal.timeout(10_000)).then(() => releaseEncodings(ended));
    }
    const released = endedReport ? ended?.playSessionId : undefined;
    if (repeat === 'RepeatOne') {
      const current = list[currentIndex];
      if (current) await startItem(current, { startTimeTicks: 0 }, undefined, released);
      return;
    }
    if (currentIndex + 1 < list.length) {
      indexRef.current = currentIndex + 1;
      setIndex(currentIndex + 1);
      await startItem(list[currentIndex + 1], { startTimeTicks: 0 }, undefined, released);
      return;
    }
    if (repeat === 'RepeatAll' && list[0]) {
      indexRef.current = 0;
      setIndex(0);
      await startItem(list[0], { startTimeTicks: 0 }, undefined, released);
      return;
    }
    await stop();
  }, [cancelPendingSkip, releaseEncodings, repeat, retireFailedStream, startItem, stop]);

  const previous = useCallback(async () => {
    // Starting a title, even the same one again, ends a gathering run of skips.
    cancelPendingSkip();
    // Rewinding is for a file. A broadcast is always "past five seconds" and
    // cannot be rewound, so it goes straight to the item before it.
    const current = streamRef.current;
    // Until a pending item's stream arrives, the stream and the clock are the
    // outgoing item's. Nothing of the pending one has played, so there is
    // nothing to rewind.
    const pending = current?.item.Id !== queueRef.current[indexRef.current]?.Id;
    const live = current ? isLiveStream(current.item, current) : false;
    if (!pending && !live && positionRef.current > 5) {
      seek(0);
      return;
    }
    const currentIndex = indexRef.current;
    if (currentIndex <= 0) {
      seek(0);
      return;
    }
    indexRef.current = currentIndex - 1;
    setIndex(currentIndex - 1);
    await startItem(queueRef.current[currentIndex - 1], { startTimeTicks: 0 });
  }, [cancelPendingSkip, seek, startItem]);

  const restartWith = useCallback(async (patch: PlayOptions) => {
    // Read before it is dropped: the run's target is where this restart goes.
    const pending = pendingSkipRef.current;
    cancelPendingSkip();
    const current = streamRef.current;
    const nextItem = queueRef.current[indexRef.current];
    if (!current || !nextItem) return;
    // The live stream and the queue disagree while a start is still in flight —
    // picking an episode and then a track before it had attached. That start
    // owns the player, and a source id from the outgoing item would ask
    // Jellyfin for a source this one does not have; it also sets the track
    // state itself when it lands, so the panel corrects rather than lying.
    if (current.item.Id !== nextItem.Id) return;
    // Read before the stop, not after it. Not the element's own time either: a
    // change made while a previous restart is still attaching would read the
    // transient zero and send the viewer back to the beginning. Switching
    // subtitles twice in a row hit this exactly.
    // The outgoing element is still where the viewer was while a move is on
    // its way in, so it only answers once the newest start has attached:
    // - a run of skips gathering, or a seek or restart still stopping the old
    //   stream (its claim not yet made into a request): the clock, which each
    //   of them set to where they are going;
    // - a start of this title asked for but not attached: what it asked for.
    //   Not the clock, which may still read zero, or the previous title.
    // Otherwise a track change inside that window dropped the skip or the seek.
    const last = lastRequestRef.current;
    const claimed = last?.token === startTokenRef.current;
    let startTimeTicks: number;
    if (pending?.itemId === current.item.Id || !claimed) startTimeTicks = secondsToTicks(positionRef.current);
    else if (!last.attached && last.itemId === current.item.Id) startTimeTicks = last.request.startTimeTicks ?? secondsToTicks(positionRef.current);
    else startTimeTicks = positionToReport(mediaRef.current, current, reachedStartRef.current) || secondsToTicks(positionRef.current);
    // As `seek` does: a change that overtakes this one, while it is still
    // stopping the old stream, starts from here too.
    setPositionSeconds(ticksToSeconds(startTimeTicks));
    // Carried for the same reason as the position: changing a track restarts
    // the stream, and a restart plays, so switching audio while paused resumed
    // playback. Read from the latch rather than the element — see
    // `pausedIntentRef`. Reading `mediaRef.current.paused` here looks right and
    // is not: `attachMedia` plays the element, so a second change made while
    // the first was still attaching saw `false` and resumed.
    const wasPaused = pausedIntentRef.current;
    const stillCurrent = reserveStart(startTokenRef);
    clearTimers();
    await releaseEncodings(current);
    // A newer change was made while the stop was in flight, so that one owns
    // the player; finishing this chain would apply a selection the viewer has
    // already moved on from.
    if (!stillCurrent()) return;
    await startItem(nextItem, {
      startTimeTicks,
      // The refs, read here rather than passed in by the caller: every setter
      // writes them synchronously, so the restart that wins the claim above
      // carries the viewer's newest pick — including one made while this stop
      // was in flight, and including a client-side subtitle swap, which does
      // not restart at all and so has no restart of its own to carry it.
      audioStreamIndex: audioIndexRef.current,
      subtitleStreamIndex: subtitleIndexRef.current,
      // The source the indexes belong to, without which Jellyfin ignores them.
      mediaSourceId: current.mediaSource.Id,
      maxStreamingBitrate: patch.maxStreamingBitrate ?? maxBitrate,
      enableDirectPlay: patch.enableDirectPlay,
      enableDirectStream: patch.enableDirectStream,
      startPaused: wasPaused,
    }, stillCurrent, current.playSessionId);
  }, [cancelPendingSkip, maxBitrate, releaseEncodings, setPositionSeconds, startItem]);

  // Published for the burn-in fallback in applySubtitleTrack, which sits above
  // this and so cannot depend on it directly.
  useEffect(() => { restartRef.current = restartWith; });

  const setAudioStream = useCallback(async (streamIndex: number) => {
    audioIndexRef.current = streamIndex;
    setAudioStreamIndex(streamIndex);
    await restartWith({});
  }, [restartWith]);

  /**
   * Switch subtitles, restarting the stream only when one has to be burned in.
   *
   * jellyfin-web swaps an External track on the element and leaves the stream
   * alone (playbackmanager.js `setSubtitleStreamIndex`); only a track Jellyfin
   * has to encode into the picture — PGS, VOBSUB — needs a new stream, and so
   * does turning one of those off. Restarting for every change made each toggle
   * a multi-second stall and started a fresh transcode, which is what made
   * flipping between two tracks a few times so punishing.
   */
  const setSubtitleStream = useCallback(async (streamIndex: number) => {
    const current = streamRef.current;
    const previousIndex = subtitleIndexRef.current;
    subtitleIndexRef.current = streamIndex;
    setSubtitleStreamIndex(streamIndex);
    if (!current) return;
    if (subtitleNeedsOwnStream(current, streamIndex) || subtitleNeedsOwnStream(current, previousIndex)) {
      await restartWith({});
      return;
    }
    await applySubtitleTrack(current, streamIndex);
  }, [applySubtitleTrack, restartWith]);

  // Which quality pick is the newest, for one still waiting on its speed test.
  const bitratePickRef = useRef(0);
  const setMaxBitrate = useCallback(async (bitrate: number) => {
    const choice = normalizeBitrateChoice(bitrate);
    const pick = ++bitratePickRef.current;
    setMaxBitrateState(choice);
    setEffectiveMaxBitrate(effectiveBitrate(choice, bandwidthRef.current.ceiling));
    try { localStorage.setItem(PLAYBACK_POLICY_KEY, String(choice)); } catch { /* best effort */ }
    // Picking Automatic measures the link again first, however recent the last
    // test, as jellyfin-web's does (playbackmanager.js `setMaxStreamingBitrate`).
    // The stream on screen would share the link with the test and make it
    // read slow, so hls.js stops loading for it; a stream Helprr cannot pause
    // (Safari's own HLS, a file) lets this test raise the ceiling only. The
    // stopped stream is never resumed: this restart replaces it, or a newer
    // pick's does.
    if (choice === 0 && streamRef.current && streamRef.current.item.MediaType !== 'Audio') {
      const hls = hlsRef.current;
      hls?.stopLoad();
      await measureLink(Boolean(hls));
      if (pick !== bitratePickRef.current) return;
    }
    await restartWith({ maxStreamingBitrate: choice });
  }, [measureLink, restartWith]);

  const skipSegment = useCallback((segment: MediaSegment) => {
    if (segment.EndTicks) seek(ticksToSeconds(segment.EndTicks));
  }, [seek]);

  const setSubtitleOffset = useCallback((seconds: number) => {
    const next = Math.min(10, Math.max(-10, Number.isFinite(seconds) ? seconds : 0));
    subtitleOffsetRef.current = next;
    setSubtitleOffsetSeconds(next);
    const octopus = assRef.current as { timeOffset?: number } | null;
    if (octopus) octopus.timeOffset = ticksToSeconds(streamRef.current?.transcodingOffsetTicks) - next;
    const textTrack = mediaRef.current?.textTracks?.[0];
    if (textTrack) delayCues(textTrack, next);
  }, []);

  const setRepeatMode = useCallback((mode: RepeatMode) => {
    repeatRef.current = mode;
    setRepeat(mode);
  }, []);

  const toggleShuffle = useCallback(() => {
    setShuffled((current) => {
      const nextShuffled = !current;
      shuffledRef.current = nextShuffled;
      const currentItem = queueRef.current[indexRef.current];
      if (!currentItem) return nextShuffled;
      const base = orderRef.current.length ? orderRef.current : queueRef.current;
      let nextQueue: JellyfinItem[];
      if (nextShuffled) {
        const rest = shuffleInPlace(base.filter((candidate) => candidate.Id !== currentItem.Id));
        nextQueue = [currentItem, ...rest];
      } else {
        nextQueue = base;
        const restored = Math.max(0, nextQueue.findIndex((candidate) => candidate.Id === currentItem.Id));
        indexRef.current = restored;
        setIndex(restored);
      }
      queueRef.current = nextQueue;
      if (nextShuffled) {
        indexRef.current = 0;
        setIndex(0);
      }
      setQueue(nextQueue);
      return nextShuffled;
    });
  }, []);

  useEffect(() => {
    const el = mediaRef.current;
    if (!el) return undefined;
    // The shared element can still emit events after its attempt was retired.
    const isCurrent = () => lastRequestRef.current?.attached
      && lastRequestRef.current.token === startTokenRef.current;
    const onTime = () => {
      if (!isCurrent()) return;
      if (el.currentTime > 0) reachedStartRef.current = true;
      // A progressive transcode's element counts from where it was started.
      const offset = ticksToSeconds(streamRef.current?.transcodingOffsetTicks);
      // A new source puts the element at zero (with a timeupdate) until it has
      // seeked itself to its start: not where the viewer is, which the start
      // already put on the clock. On an iPhone the readout said 0:00 for the
      // whole reload of a track change.
      const start = ticksToSeconds(streamRef.current?.startTimeTicks) - offset;
      if (!reachedStartRef.current && el.currentTime === 0 && start > 0) return;
      // A run of skips is still gathering: keep showing where it will land.
      if (!pendingSkipRef.current) setPositionSeconds(offset + el.currentTime);
      if (el.duration && Number.isFinite(el.duration)) setDurationSeconds(offset + el.duration);
    };
    let stallTimer: ReturnType<typeof setTimeout> | undefined;
    const clearStall = () => { clearTimeout(stallTimer); stallTimer = undefined; };
    const onWaiting = () => {
      if (!isCurrent() || stallTimer || el.paused || !reachedStartRef.current) return;
      const current = streamRef.current;
      // A broadcast that ends or drops out leaves Jellyfin's playlist open with
      // nothing added to it, so neither the element nor hls.js ever fails.
      if (current && isLiveStream(current.item, current)) armPlayDeadlineRef.current(true);
      const session = current?.playSessionId;
      stallTimer = setTimeout(() => {
        stallTimer = undefined;
        if (isCurrent() && !el.paused && el.readyState < 3 && streamRef.current?.playSessionId === session) bandwidthRef.current.stalled();
      }, 3_000);
    };
    const onPlay = () => { if (isCurrent() && streamRef.current) setStatus(el.readyState >= 3 ? 'playing' : 'loading'); };
    const onPlaying = () => { clearStall(); clearPlayDeadline(playDeadlineRef); onPlay(); };
    const onPause = () => {
      clearPlayDeadline(playDeadlineRef);
      if (isCurrent() && streamRef.current) setStatus('paused');
    };
    const onEnded = () => {
      if (!isCurrent()) return;
      // A channel has no end: its source went away. Moving on closed the player
      // without a word.
      if (streamRef.current?.item.Type === 'TvChannel') void failPlayback(CHANNEL_STOPPED);
      else void next();
    };
    const onVolume = () => {
      setVolumeState(el.volume);
      setMutedState(el.muted);
    };
    const onError = () => {
      if (!isCurrent()) return;
      const current = streamRef.current;
      const nextItem = queueRef.current[indexRef.current];
      // Another item's start is in flight and owns the player (see
      // `restartWith`). This error is the outgoing element's; recovering it
      // would start the incoming item at the outgoing one's position.
      if (current && nextItem && current.item.Id !== nextItem.Id) return;
      if (!current || !nextItem || retryingRef.current === current) {
        // failPlayback, not a bare error: a token revoked mid-stream reaches the
        // element as an indistinguishable media error.
        if (current) void failPlayback('This title could not be played.');
        return;
      }
      if (current.playMethod === 'DirectPlay' || current.playMethod === 'DirectStream') {
        retryingRef.current = current;
        failureReleaseRef.current = releaseEncodings(current);
        void startItem(nextItem, {
          startTimeTicks: positionToReport(el, current, reachedStartRef.current),
          audioStreamIndex: audioIndexRef.current,
          subtitleStreamIndex: subtitleIndexRef.current,
          mediaSourceId: current.mediaSource.Id,
          maxStreamingBitrate: maxBitrate,
          enableDirectPlay: false,
          enableDirectStream: false,
          // Dropping to a transcode is this player's own recovery, not a
          // request to start playing: a title paused when its direct stream
          // failed must come back paused.
          startPaused: pausedIntentRef.current,
        }, undefined, current.playSessionId).finally(() => { if (retryingRef.current === current) retryingRef.current = null; });
      } else {
        // Already transcoding, so there is no lower fallback to drop to. This is
        // the path a revocation during an active transcode lands on.
        void failPlayback('This title could not be played.');
      }
    };
    el.addEventListener('timeupdate', onTime);
    el.addEventListener('waiting', onWaiting);
    el.addEventListener('playing', onPlaying);
    el.addEventListener('play', onPlay);
    el.addEventListener('pause', onPause);
    el.addEventListener('ended', onEnded);
    el.addEventListener('volumechange', onVolume);
    el.addEventListener('error', onError);
    return () => {
      clearStall();
      el.removeEventListener('waiting', onWaiting);
      el.removeEventListener('playing', onPlaying);
      el.removeEventListener('timeupdate', onTime);
      el.removeEventListener('play', onPlay);
      el.removeEventListener('pause', onPause);
      el.removeEventListener('ended', onEnded);
      el.removeEventListener('volumechange', onVolume);
      el.removeEventListener('error', onError);
    };
  }, [failPlayback, maxBitrate, mountedMedia, next, releaseEncodings, setPositionSeconds, startItem]);

  useEffect(() => {
    clearTimers();
    if (status !== 'playing' && status !== 'paused') return undefined;
    const reportProgress = (onlyPauseChange: boolean) => {
      const current = streamRef.current;
      const el = mediaRef.current;
      if (!current || !el || el.readyState < 2
        || !lastRequestRef.current?.attached || lastRequestRef.current.token !== startTokenRef.current) return;
      if (onlyPauseChange) {
        // Only for the stream whose start was reported. A Stop, a failure, an
        // ending or a restart has retired the attempt (the token above) by
        // the time its own pause gets here, so no progress follows a Stopped.
        const known = reportedPauseRef.current;
        if (!known || known.stream !== current || known.paused === el.paused) return;
      }
      reportedPauseRef.current = { stream: current, paused: el.paused };
      const body: Parameters<typeof report>[2] = {
        positionTicks: positionToReport(el, current, reachedStartRef.current),
        isPaused: el.paused,
        volumeLevel: Math.round(el.volume * 100),
        isMuted: el.muted,
        playbackRate: el.playbackRate,
        audioStreamIndex: audioIndexRef.current,
        subtitleStreamIndex: subtitleIndexRef.current,
        repeatMode: repeatRef.current,
        shuffleMode: shuffledRef.current ? 'Shuffle' : 'Sorted',
        playbackStartTimeTicks: playbackStartRef.current,
        maxStreamingBitrate: maxBitrate || undefined,
      };
      // After the start report only, not after each other: one slow request
      // must not hold up the reports behind it.
      void reportChainRef.current.then(() => report('progress', current, body)).catch(() => undefined);
    };
    // A pause or resume reaches Jellyfin now, as jellyfin-web reports its
    // `pause` and `unpause` at once; it used to wait up to 10 s for the next
    // tick, with Jellyfin showing the title playing meanwhile. The status
    // change restarts the interval, so no tick follows close behind.
    reportProgress(true);
    progressTimer.current = setInterval(() => reportProgress(false), 10_000);
    return clearTimers;
  }, [maxBitrate, status, stream]);

  /**
   * Re-place the cues. One writer, called from the three things that move them:
   * a new track, the viewer's Raise/Lower, and the chrome appearing or resizing.
   * A second writer here is what once made Raise/Lower silently do nothing.
   */
  const refreshCueLines = useCallback(() => {
    const el = mediaRef.current;
    const textTrack = el?.textTracks?.[0];
    if (!el || !textTrack) return;
    liftCueContainer(el, applyCueLine(textTrack, cueLineRef.current, obstructionRef.current, el.getBoundingClientRect().height));
  }, [mediaRef]);

  useEffect(() => {
    cueLineRef.current = subtitleCueLine(subtitleAppearance.verticalPosition);
    refreshCueLines();
  }, [refreshCueLines, subtitleAppearance.verticalPosition]);

  const reportChromeObstruction = useCallback((px: number) => {
    const next = Number.isFinite(px) ? Math.max(0, Math.round(px)) : 0;
    if (next === obstructionRef.current) return;
    obstructionRef.current = next;
    refreshCueLines();
  }, [refreshCueLines]);

  /**
   * Clear anything this device left playing the last time it was killed.
   *
   * `pagehide` below covers a closed tab and a navigation away, but not an app
   * being terminated: iOS fires no lifecycle event at all when a standalone PWA
   * is killed from the app switcher, so no Stopped is ever sent and the session
   * and its transcode outlive the app. Starting up is the first moment this
   * device can say so. Only when nothing is playing here, and the server
   * ignores any session still reporting, so a second tab sharing this device id
   * is not stopped out from under itself. Skipped without jellyfin.view: such
   * a user can't have played anything here, and the route would refuse them.
   */
  useEffect(() => {
    if (!canUseJellyfin || streamRef.current) return;
    void fetch('/api/jellyfin/stream/orphans', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceId: getJellyfinPlaybackDeviceId() }),
    }).catch(() => {});
  }, [canUseJellyfin]);

  // Report Stopped when the page goes away. Without this the Jellyfin session
  // lingers in Active Devices and a transcode keeps running until Jellyfin's own
  // idle timeout. `persisted` means the page went into the bfcache and may come
  // back, so leave playback alone there. Deliberately not hooked to
  // `visibilitychange`: backgrounding the PWA on iOS must not kill audio.
  useEffect(() => {
    const onPageHide = (event: PageTransitionEvent) => {
      if (event.persisted) return;
      const current = streamRef.current;
      if (!current) return;
      if (failedStopRef.current !== current) beaconStopped(current, positionToReport(mediaRef.current, current, reachedStartRef.current));
      streamRef.current = null;
    };
    window.addEventListener('pagehide', onPageHide);
    return () => window.removeEventListener('pagehide', onPageHide);
  }, []);

  /**
   * `skip` and `previous` both close over `positionSeconds`, which `timeupdate`
   * rewrites about four times a second, so every one of them is a new function
   * on every tick. Reading them through a ref lets the handlers below register
   * once, the same trick the listener effects above use to avoid re-binding.
   */
  const transportRef = useRef({ next, previous, seek, skip });
  useEffect(() => { transportRef.current = { next, previous, seek, skip }; });

  /**
   * Keyed on the stream, not on the transport callbacks.
   *
   * Assigning `mediaSession.metadata` hands iOS a fresh MediaMetadata and it
   * re-renders the Now Playing surface, re-fetching the artwork. With the
   * callbacks in this effect's dependencies that happened on every tick, and
   * the Dynamic Island's artwork span the whole time a video was playing —
   * stopping on pause only because `timeupdate` stops there too.
   */
  useEffect(() => {
    const current = streamRef.current?.item;
    if (!current || typeof navigator === 'undefined' || !navigator.mediaSession) return;
    const artwork = jellyfinPosterUrl(current, 512);
    navigator.mediaSession.metadata = new MediaMetadata({
      title: current.Name,
      artist: current.SeriesName || current.AlbumArtist || current.Artists?.join(', ') || 'Jellyfin',
      album: current.SeasonName || current.Album || '',
      artwork: artwork ? [{ src: artwork, sizes: '512x512', type: 'image/jpeg' }] : [],
    });
  }, [stream]);

  useEffect(() => {
    if (typeof navigator === 'undefined' || !navigator.mediaSession) return;
    // These are viewer actions too — a pause from the lock screen has to reach
    // the latch, or the next track change would undo it.
    navigator.mediaSession.setActionHandler('play', () => {
      pausedIntentRef.current = false;
      void mediaRef.current?.play();
      armPlayDeadlineRef.current();
    });
    navigator.mediaSession.setActionHandler('pause', () => {
      pausedIntentRef.current = true;
      mediaRef.current?.pause();
    });
    navigator.mediaSession.setActionHandler('previoustrack', () => { void transportRef.current.previous(); });
  }, []);

  // Only while there is something to go to: the lock screen, the media
  // notification and a headphone's double tap all press this one.
  const canGoNext = hasNextItem({ queue, index, repeat });
  useEffect(() => {
    if (typeof navigator === 'undefined' || !navigator.mediaSession) return;
    navigator.mediaSession.setActionHandler('nexttrack', canGoNext ? () => { void transportRef.current.next(); } : null);
  }, [canGoNext]);

  // The seek controls are registered apart from the rest because a broadcast
  // must not offer them: a handler left in place puts dead skip buttons on the
  // lock screen.
  const live = isLiveStream(item, stream);
  useEffect(() => {
    if (typeof navigator === 'undefined' || !navigator.mediaSession) return;
    // The OS may name its own step; otherwise the viewer's chosen lengths.
    navigator.mediaSession.setActionHandler('seekbackward', live ? null : (details) => {
      transportRef.current.skip(-(details.seekOffset || useUIStore.getState().playerSkipBackSeconds));
    });
    navigator.mediaSession.setActionHandler('seekforward', live ? null : (details) => {
      transportRef.current.skip(details.seekOffset || useUIStore.getState().playerSkipForwardSeconds);
    });
    navigator.mediaSession.setActionHandler('seekto', live ? null : (details) => {
      if (typeof details.seekTime === 'number') transportRef.current.seek(details.seekTime);
    });
  }, [live]);

  const setVolume = useCallback((value: number) => {
    const el = mediaRef.current;
    const nextVolume = Math.min(1, Math.max(0, value));
    if (el) el.volume = nextVolume;
    setVolumeState(nextVolume);
  }, []);

  const setMuted = useCallback((value: boolean) => {
    const el = mediaRef.current;
    if (el) el.muted = value;
    setMutedState(value);
  }, []);

  const setPlaybackRate = useCallback((rate: number) => {
    const el = mediaRef.current;
    if (el) {
      el.defaultPlaybackRate = rate;
      el.playbackRate = rate;
    }
    setPlaybackRateState(rate);
  }, []);

  /**
   * Replay whatever the gate interrupted. The queue is untouched by a gated
   * attempt, so the pending item is still at the current index — no need to
   * stash it separately.
   */
  const retryAfterConnect = useCallback(() => {
    const pending = queueRef.current[indexRef.current];
    if (!pending) {
      setNeedsJellyfinConnect(false);
      return;
    }
    // No startTimeTicks: the gated attempt never played, so startItem should
    // fall back to the item's own resume point like a fresh play would.
    // Only when the stored stream is this item's — after a gate it may still
    // be the one that was playing before, and so are the live track choices.
    const own = streamRef.current?.item.Id === pending.Id;
    const last = lastRequestRef.current?.itemId === pending.Id ? lastRequestRef.current : null;
    void startItem(pending, {
      audioStreamIndex: own ? audioIndexRef.current : last?.request.audioStreamIndex,
      subtitleStreamIndex: own ? subtitleIndexRef.current : last?.request.subtitleStreamIndex,
      mediaSourceId: own ? streamRef.current!.mediaSource.Id : last?.request.mediaSourceId,
      maxStreamingBitrate: maxBitrate,
    });
  }, [maxBitrate, startItem]);

  const retry = useCallback(() => {
    const pending = queueRef.current[indexRef.current];
    if (!pending) return;
    const current = streamRef.current?.item.Id === pending.Id ? streamRef.current : null;
    const last = lastRequestRef.current?.itemId === pending.Id ? lastRequestRef.current : null;
    // Taken when the attempt failed: its own target if it never attached (a
    // seek or quality change mid-title), where the viewer was if it had
    // played. Never the item's stored resume point.
    void startItem(pending, {
      startTimeTicks: last?.retryTicks ?? last?.request.startTimeTicks,
      // The live track choices belong to the stream that is playing: for an item
      // whose stream never attached, its own last request (or its defaults).
      audioStreamIndex: current ? audioIndexRef.current : last?.request.audioStreamIndex,
      subtitleStreamIndex: current ? subtitleIndexRef.current : last?.request.subtitleStreamIndex,
      mediaSourceId: last?.request.mediaSourceId ?? current?.mediaSource.Id,
      maxStreamingBitrate: maxBitrate,
      startPaused: pausedIntentRef.current,
    });
  }, [maxBitrate, startItem]);

  const value = useMemo<PlaybackState>(() => ({
    queue,
    index,
    item,
    stream,
    status,
    error,
    needsJellyfinConnect,
    retryAfterConnect,
    retry,
    volume,
    muted,
    playbackRate,
    maxBitrate,
    effectiveMaxBitrate,
    repeat,
    shuffled,
    videoExpanded,
    queueOpen,
    segments,
    audioStreamIndex,
    subtitleStreamIndex,
    subtitleOffsetSeconds,
    playItems,
    playItem,
    addToQueue,
    playQueueIndex,
    togglePause,
    stop,
    seek,
    skip,
    next,
    previous,
    setVolume,
    setMuted,
    setPlaybackRate,
    setAudioStream,
    setSubtitleStream,
    setMaxBitrate,
    setRepeat: setRepeatMode,
    toggleShuffle,
    setVideoExpanded,
    setQueueOpen,
    skipSegment,
    setSubtitleOffset,
    reportChromeObstruction,
  }), [
    addToQueue, audioStreamIndex, error, index, item, maxBitrate, effectiveMaxBitrate, muted,
    needsJellyfinConnect, next, playItem, retry, retryAfterConnect,
    playItems, playQueueIndex, playbackRate, previous, queue, queueOpen, repeat, seek,
    segments, reportChromeObstruction, setAudioStream, setMaxBitrate, setMuted, setPlaybackRate, setRepeatMode, setSubtitleOffset,
    setSubtitleStream, setVolume, shuffled, skip, skipSegment, status, stop, stream, subtitleOffsetSeconds,
    subtitleStreamIndex, togglePause, toggleShuffle, videoExpanded, volume,
  ]);

  const clock = useMemo(() => ({ positionSeconds, durationSeconds }), [positionSeconds, durationSeconds]);
  return (
    <PlaybackContext.Provider value={value}>
      <ClockContext.Provider value={clock}>
      <MediaRefContext.Provider value={mediaRef}>
        <MediaMountContext.Provider value={mountMedia}>{children}</MediaMountContext.Provider>
      </MediaRefContext.Provider>
      </ClockContext.Provider>
    </PlaybackContext.Provider>
  );
}

export function useJellyfinPlaybackState(): PlaybackState {
  const value = useContext(PlaybackContext);
  if (!value) throw new Error('useJellyfinPlayback must be used within JellyfinPlaybackProvider');
  return value;
}

export function useJellyfinPlayback(): PlaybackContextValue {
  return { ...useJellyfinPlaybackState(), ...useContext(ClockContext) };
}

export function useJellyfinMediaMount(): (element: HTMLVideoElement | null) => void {
  const mount = useContext(MediaMountContext);
  if (!mount) throw new Error('Player host must be within JellyfinPlaybackProvider');
  return mount;
}

export function useJellyfinMediaRef(): React.RefObject<HTMLVideoElement | null> {
  const mediaRef = useContext(MediaRefContext);
  if (!mediaRef) throw new Error('useJellyfinMediaRef must be used within JellyfinPlaybackProvider');
  return mediaRef;
}

export function audioStreams(stream: HelprrStreamInfo | null): JellyfinMediaStream[] {
  return (stream?.mediaSource.MediaStreams ?? []).filter((candidate) => candidate.Type === 'Audio');
}

export function subtitleStreams(stream: HelprrStreamInfo | null): JellyfinMediaStream[] {
  return (stream?.mediaSource.MediaStreams ?? []).filter((candidate) => candidate.Type === 'Subtitle');
}

/**
 * Whether the transport shows Play rather than Pause. Only something playing,
 * or on its way to playing, can be paused: after a failed start nothing is,
 * and a Pause button there claimed otherwise.
 */
export function transportShowsPlay(status: PlaybackContextValue['status']): boolean {
  return status !== 'playing' && status !== 'loading';
}

/**
 * Whether Next has somewhere to go. With nothing after the title and no
 * repeat, `next` ends playback: right when a title runs out, but a Next
 * pressed on a lone film would close it, so no control offers it then.
 */
export function hasNextItem({ queue, index, repeat }: Pick<PlaybackContextValue, 'queue' | 'index' | 'repeat'>): boolean {
  return repeat === 'RepeatOne' || repeat === 'RepeatAll' || index + 1 < queue.length;
}

export function playMethodLabel(method: JellyfinPlayMethod | undefined): string {
  if (method === 'DirectPlay') return 'Direct play';
  if (method === 'DirectStream') return 'Direct stream';
  if (method === 'Transcode') return 'Transcode';
  return '';
}
