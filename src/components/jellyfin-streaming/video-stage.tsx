'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import dynamic from 'next/dynamic';
import { usePathname } from 'next/navigation';
import { flushSync } from 'react-dom';
const JellyfinConnectForm = dynamic(() => import('@/components/settings/jellyfin-connect-form').then((module) => module.JellyfinConnectForm));
import {
  ChevronDown,
  Gauge,
  ListMusic,
  ListVideo,
  LoaderCircle,
  Lock,
  LockOpen,
  Maximize,
  Minimize,
  Pause,
  PictureInPicture2,
  Play,
  Repeat,
  Repeat1,
  RotateCcw,
  RotateCw,
  Settings,
  Shuffle,
  SkipBack,
  SkipForward,
  Subtitles,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { RadioGroup } from '@/components/ui/radio-group';
import {
  audioStreams,
  hasNextItem,
  playMethodLabel,
  repeatLabel,
  subtitleStreams,
  transportShowsPlay,
  useJellyfinMediaRef,
  useJellyfinPlayback,
} from '@/components/jellyfin-streaming/playback-provider';
const QueuePanel = dynamic(() => import('@/components/jellyfin-streaming/queue-panel').then((module) => module.QueuePanel));
import { LiveBadge } from '@/components/jellyfin-streaming/live-badge';
import { usePlayerSheet } from '@/components/jellyfin-streaming/use-player-sheet';
import { returnFocusFromRemoved } from '@/lib/focus-return';
import { isOverlayPopState, useCloseOnBack } from '@/lib/overlay-history';
import { isDocumentFullscreen, toggleFullscreen } from '@/lib/jellyfin-playback/browser';
import { bitrateOptions } from '@/lib/jellyfin-playback/device-profile';
import { formatClock, ticksToSeconds } from '@/lib/jellyfin-playback/device';
import { jellyfinPosterUrl } from '@/lib/jellyfin-playback/image';
import { isLiveStream } from '@/lib/jellyfin-playback/live-stream';
import { activeLyricIndex, normalizeJellyfinLyrics } from '@/lib/jellyfin-playback/lyrics';
import { FadeInImage } from '@/components/media/fade-in-image';
import { cn } from '@/lib/utils';
import { jsonFetcher } from '@/lib/query-fetch';
import { queryKeys } from '@/lib/query-keys';
import type { LyricsResponse } from '@/types/jellyfin-streaming';
import { useUIStore } from '@/lib/store';
import { SKIP_LENGTH_OPTIONS } from '@/lib/jellyfin-playback/skip-length';
import {
  DROP_SHADOW_OPTIONS as DROP_SHADOWS,
  FONT_OPTIONS as SUBTITLE_FONTS,
  TEXT_BACKGROUND_OPTIONS as TEXT_BACKGROUNDS,
  TEXT_COLOR_OPTIONS as TEXT_COLORS,
  TEXT_SIZE_OPTIONS as TEXT_SIZES,
  subtitleCueCss,
  type SubtitleAppearance,
  type SubtitleDropShadow,
  type SubtitleFont,
  type SubtitleTextSize,
} from '@/lib/jellyfin-playback/subtitle-appearance';
import {
  pickTrickplayResolution,
  trickplayMaxWidth,
  trickplayTileAt,
  type TrickplayTile,
} from '@/lib/jellyfin-playback/trickplay';

/** Player element class the ::cue rule is scoped to. */
const VIDEO_CLASS = 'hpr-jf-video';

/**
 * How long the chrome stays up after the last interaction.
 *
 * 3.5s is the streaming-player convention — YouTube and Netflix both hide at
 * around three seconds, and on both the first tap after that is spent bringing
 * the controls back rather than pressing what is under the finger. Lengthening
 * it here would make this player the odd one out.
 *
 * What those players also do, and what this one did not, is treat *using* the
 * controls as activity: the countdown restarts on every interaction. Only
 * `pointermove`, `keydown` and a bare-surface tap restarted it here, and touch
 * produces none of the first two — so tapping a control 2.5s in still left
 * one second, measured on the device. `revealControls` is therefore wired to
 * the chrome itself (below) as well.
 */
const CONTROLS_HIDE_MS = 3500;

/** Two taps on the same side closer together than this are a double-tap. */
const DOUBLE_TAP_MS = 300;
/** Once a double-tap has skipped, each further tap on that side within this adds a step. */
const TAP_STREAK_MS = 700;
/** How long the unlock button stays up after a tap on a locked player. */
const UNLOCK_HINT_MS = 3000;
/** A touch that moves further than this, or is held longer, is a drag or a press, not a tap. */
const TAP_SLOP_PX = 10;
const TAP_MAX_MS = 500;
/** How long after a handled tap the browser's own click for it is swallowed. */
const TAP_CLICK_SUPPRESS_MS = 600;

const COARSE_POINTER_QUERY = '(pointer: coarse)';

function subscribeCoarsePointer(onChange: () => void) {
  const list = window.matchMedia?.(COARSE_POINTER_QUERY);
  list?.addEventListener?.('change', onChange);
  return () => list?.removeEventListener?.('change', onChange);
}

/** Phones and tablets: the centre transport, double-tap, lock and rotation are for them. */
function useCoarsePointer(): boolean {
  return useSyncExternalStore(
    subscribeCoarsePointer,
    () => window.matchMedia?.(COARSE_POINTER_QUERY).matches ?? false,
    () => false,
  );
}

function subscribeFullscreen(onChange: () => void) {
  document.addEventListener('fullscreenchange', onChange);
  document.addEventListener('webkitfullscreenchange', onChange);
  return () => {
    document.removeEventListener('fullscreenchange', onChange);
    document.removeEventListener('webkitfullscreenchange', onChange);
  };
}

/**
 * Whether the page is fullscreen, however it got there: the button, the `f`
 * key, or the browser's own control or Escape. iPhone's video-only fullscreen
 * covers the page, button included, so it has nothing to show.
 */
function useDocumentFullscreen(): boolean {
  return useSyncExternalStore(subscribeFullscreen, () => isDocumentFullscreen(document), () => false);
}

/**
 * Whether the stream has run dry mid-play: the element is waiting for data it
 * was asked to play. The provider's status stays `playing` through a stall
 * (progress reports carry on), so without this a stalled HLS stream showed the
 * Pause icon as if it were playing.
 */
function useStalled(mediaRef: React.RefObject<HTMLVideoElement | null>, stream: unknown): boolean {
  const [stalled, setStalled] = useState(false);
  useEffect(() => {
    const el = mediaRef.current;
    if (!el) return undefined;
    const onWaiting = () => setStalled(!el.paused);
    const onResumed = () => setStalled(false);
    const resumed = ['playing', 'pause', 'emptied', 'ended'] as const;
    el.addEventListener('waiting', onWaiting);
    resumed.forEach((type) => el.addEventListener(type, onResumed));
    return () => {
      el.removeEventListener('waiting', onWaiting);
      resumed.forEach((type) => el.removeEventListener(type, onResumed));
    };
  }, [mediaRef, stream]);
  return stalled;
}

type TapSide = 'left' | 'middle' | 'right';

/**
 * A key the player must leave alone: typed into a field, or pressed inside a
 * dialog or a menu or list popup, whose keys are its own. A dialog's dropdown
 * or select renders its popup in a portal outside the dialog, hence the popup
 * roles. The player's queue panel is a dialog too, but part of the player: its
 * shortcuts keep working there, Escape included.
 */
export function keyBelongsElsewhere(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target.closest('input, textarea, select, [contenteditable="true"]')) return true;
  const owner = target.closest('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]');
  return owner !== null && !owner.hasAttribute('data-player-queue');
}

export function VideoStage({ mediaContainer }: { mediaContainer: HTMLDivElement }) {
  const mediaHost = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    mediaHost.current?.appendChild(mediaContainer);
  }, [mediaContainer]);
  const playback = useJellyfinPlayback();
  const mediaRef = useJellyfinMediaRef();
  const [controlsVisible, setControlsVisible] = useState(true);
  const [panel, setPanel] = useState<'none' | 'subs' | 'quality' | 'speed' | 'chapters' | 'stats' | 'more'>('none');
  // The control that had focus when a panel opened, for Escape to return to.
  const panelOpenerRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (panel !== 'none' && document.activeElement instanceof HTMLElement) panelOpenerRef.current = document.activeElement;
  }, [panel]);
  const coarse = useCoarsePointer();
  const fullscreen = useDocumentFullscreen();
  const stalled = useStalled(mediaRef, playback.stream);
  // Starting, or stalled while playing: the same spinner either way.
  const waiting = playback.status === 'loading' || (stalled && playback.status === 'playing');
  const skipBack = useUIStore((state) => state.playerSkipBackSeconds);
  const skipForward = useUIStore((state) => state.playerSkipForwardSeconds);
  const setSkipBack = useUIStore((state) => state.setPlayerSkipBackSeconds);
  const setSkipForward = useUIStore((state) => state.setPlayerSkipForwardSeconds);
  // Screen lock: the id of the title it was locked on, so a new title (or
  // closing the player) starts unlocked without an effect to reset it.
  const [lockedFor, setLockedFor] = useState<string | null>(null);
  const [unlockVisible, setUnlockVisible] = useState(false);
  const unlockTimerRef = useRef<number | null>(null);
  // Zoom to fill: crop a 16:9 picture to a taller screen instead of letterboxing.
  const [fill, setFill] = useState(false);
  const isAudio = playback.item?.MediaType === 'Audio';
  const isActive = playback.status !== 'idle' && Boolean(playback.item);
  const isVideo = isActive && !isAudio;
  const expanded = playback.videoExpanded && isActive;
  // A broadcast has no length: nothing below offers a position inside one.
  const live = isLiveStream(playback.item, playback.stream);
  const sheet = usePlayerSheet(isVideo && expanded);
  const visualExpanded = expanded || sheet.present;

  // Re-opening the player should always start with the chrome up. Adjusting
  // state during render avoids the cascading re-render an effect would cause.
  const [chromeWasOpen, setChromeWasOpen] = useState(expanded);
  if (expanded !== chromeWasOpen) {
    setChromeWasOpen(expanded);
    if (expanded) setControlsVisible(true);
    else setLockedFor(null);
  }
  const locked = expanded && lockedFor !== null && lockedFor === playback.item?.Id;
  // Locking unmounts the focused Lock button with the rest of the chrome; hand
  // focus to the way out so a keyboard or screen reader is not left on <body>.
  const unlockButtonRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (locked) unlockButtonRef.current?.focus({ preventScroll: true });
  }, [locked]);

  // Reading the live context through a ref keeps window listeners bound once
  // per open instead of re-binding on every timeupdate.
  const playbackRef = useRef(playback);
  useEffect(() => { playbackRef.current = playback; });

  // `pointermove` alone left touch users stranded: a stationary tap fires no
  // move event, so once the chrome auto-hid there was no way to get it back.
  // reveal() is therefore also wired to the surface tap below, and it re-arms
  // the hide timer itself so repeat activity keeps the chrome up.
  const hideTimerRef = useRef<number | null>(null);
  // Hidden with the focus on one of them, the controls stay mounted, unseen:
  // unmounting it would drop a keyboard or a screen reader to <body>.
  const chromeRef = useRef<HTMLDivElement>(null);
  const [chromeFocused, setChromeFocused] = useState(false);
  const fadeControls = useCallback(() => {
    setChromeFocused(chromeRef.current?.contains(document.activeElement) ?? false);
    setControlsVisible(false);
  }, []);
  const revealControls = useCallback(() => {
    setControlsVisible(true);
    if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    hideTimerRef.current = window.setTimeout(() => {
      if (playbackRef.current.status === 'playing') fadeControls();
    }, CONTROLS_HIDE_MS);
  }, [fadeControls]);
  const hideControls = useCallback(() => {
    if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    fadeControls();
  }, [fadeControls]);

  const showUnlock = useCallback(() => {
    setUnlockVisible(true);
    if (unlockTimerRef.current) window.clearTimeout(unlockTimerRef.current);
    unlockTimerRef.current = window.setTimeout(() => setUnlockVisible(false), UNLOCK_HINT_MS);
  }, []);
  useEffect(() => () => {
    if (unlockTimerRef.current) window.clearTimeout(unlockTimerRef.current);
  }, []);

  /**
   * Freeze the page while the player owns the screen.
   *
   * The player is a `position: fixed` sheet over the route it was started
   * from, so the document keeps both its scroll position and its scrollbar —
   * and that scrollbar is what shows up down the right-hand side of the video
   * in windowed *and* fullscreen mode, because fullscreening the documentElement
   * takes the page's own scroll container with it. Nothing behind the player is
   * reachable while it is up, so there is nothing to scroll.
   *
   * The lock is a data attribute rather than an inline style so the rule lives
   * with the rest of the section's CSS, and so a crash mid-teardown leaves one
   * stale attribute rather than a permanently unscrollable app.
   *
   * `expanded` covers the full-screen audio player too — that is the same flag
   * with an Audio item behind it.
   */
  useEffect(() => {
    if (!visualExpanded) return undefined;
    document.documentElement.dataset.watchPlayerOpen = 'true';
    return () => {
      delete document.documentElement.dataset.watchPlayerOpen;
    };
  }, [visualExpanded]);

  // Browser back used to leave the video fullscreen over whatever route it
  // landed on. Collapse to the mini player instead, so back reveals the page.
  // Not for a Back that only closed a sheet or dialog, or a dialog taking its
  // own entry off as it closes (Play in the Watch modal expands the player
  // in the same click).
  useEffect(() => {
    const collapse = (event: PopStateEvent) => {
      if (isOverlayPopState(event)) return;
      playbackRef.current.setVideoExpanded(false);
    };
    window.addEventListener('popstate', collapse);
    return () => window.removeEventListener('popstate', collapse);
  }, []);

  // The system Back closes the player's own layers before it minimizes the
  // player, one Back each, as Escape does: the queue (drawn over the player),
  // an open panel and the player itself each hold an overlay history entry
  // while they are up. The panel's goes once the player minimizes or closes,
  // since it is hidden then. The player's own one is what keeps that Back on
  // the page the player was opened from, and in the app when that page is the
  // first in its history. Not on the watch link's route, which replaces itself
  // as it starts the player: that navigation would take the entry off and
  // minimize the player with it.
  // The queue can be open before the player expands (from the mini player, then
  // a pick): it takes its entry off and puts one up again above the player's.
  const onWatchLink = usePathname()?.startsWith('/jellyfin/library/watch/') ?? false;
  const closePanel = useCallback(() => {
    setPanel('none');
    // Back to the button that opened it, rather than lost to <body>.
    panelOpenerRef.current?.focus();
  }, []);
  const queueShown = playback.queueOpen && playback.queue.length > 0;
  const closeQueue = () => playback.setQueueOpen(false);
  useCloseOnBack(queueShown && !expanded, closeQueue);
  useCloseOnBack(expanded && !onWatchLink, () => playback.setVideoExpanded(false));
  useCloseOnBack(expanded && panel !== 'none', closePanel);
  useCloseOnBack(queueShown && expanded, closeQueue);

  // The player covers the page: while it does, focus starts in the player and
  // the page behind is out of reach, or Tab and VoiceOver went on through it.
  const stageRef = useRef<HTMLDivElement>(null);
  const audioRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const player = (isAudio ? audioRef : stageRef).current;
    if (!expanded || !player) return undefined;
    if (!player.contains(document.activeElement)) {
      openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      player.focus({ preventScroll: true });
    }
    let page = document.getElementById('main');
    while (page?.parentElement && !page.parentElement.contains(player)) page = page.parentElement;
    if (!page) return undefined;
    page.inert = true;
    return () => { page.inert = false; };
  }, [expanded, isAudio]);

  // Minimizing unmounts the control that had focus (Escape's, or Minimize
  // itself), which left focus on <body>; the mini player's way back in takes
  // it instead, or after Close what opened the player. Only when focus was
  // lost: anything that took it on purpose keeps it.
  const wasExpandedRef = useRef(expanded);
  useEffect(() => {
    const collapsed = wasExpandedRef.current && !expanded;
    wasExpandedRef.current = expanded;
    const focused = document.activeElement;
    if (!collapsed || (focused && focused !== document.body && !stageRef.current?.contains(focused))) return;
    const next = isActive ? document.querySelector<HTMLElement>('[data-now-playing-expand]') : openerRef.current;
    next?.focus({ preventScroll: true });
  }, [expanded, isActive]);

  useEffect(() => {
    if (!expanded) return undefined;
    // Arm the first hide without touching state — controlsVisible is reset to
    // true during render whenever the player opens (below).
    hideTimerRef.current = window.setTimeout(() => {
      if (playbackRef.current.status === 'playing') fadeControls();
    }, CONTROLS_HIDE_MS);
    // A finger that drifts during a tap also fires pointermove, which would
    // bring back the controls the same tap just hid. Only a mouse reveals by
    // moving; everything else reveals by tapping.
    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerType === 'mouse') revealControls();
    };
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('keydown', revealControls);
    return () => {
      if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('keydown', revealControls);
    };
  }, [expanded, fadeControls, revealControls]);

  // Not :focus-visible, which Chrome also matches on a clicked button once a key is pressed.
  const tabbedRef = useRef(false);
  useEffect(() => {
    if (!expanded) return undefined;
    const onPointerDown = () => { tabbedRef.current = false; };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Tab') tabbedRef.current = true;
      if (event.defaultPrevented || keyBelongsElsewhere(event.target)) return;
      // A browser shortcut (Ctrl+5, Ctrl+F, Alt+Left) is not for the player.
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      // In a panel's choice list (audio, subtitles, quality, speed) the keys
      // pick an option; only Escape still closes the panel.
      if (event.key !== 'Escape' && event.target instanceof HTMLElement && event.target.closest('[role="radiogroup"]')) return;
      const p = playbackRef.current;
      if (!p.item) return;
      // Space presses the button Tab went to. One that was clicked leaves it to pause.
      if (event.key === ' ' && tabbedRef.current && event.target instanceof HTMLElement && event.target.closest('button')) return;
      if (event.key === ' ' || event.key === 'k') { event.preventDefault(); p.togglePause(); }
      if (event.key === 'ArrowLeft' || event.key === 'j') p.skip(-useUIStore.getState().playerSkipBackSeconds);
      if (event.key === 'ArrowRight' || event.key === 'l') p.skip(useUIStore.getState().playerSkipForwardSeconds);
      if (event.key === 'ArrowUp') { event.preventDefault(); p.setVolume(Math.min(1, p.volume + 0.05)); }
      if (event.key === 'ArrowDown') { event.preventDefault(); p.setVolume(Math.max(0, p.volume - 0.05)); }
      // The top-most layer first, as the system Back closes the top overlay
      // first: the queue (drawn over the player), then an open panel, and
      // only then the player itself.
      if (event.key === 'Escape') {
        if (p.queueOpen && p.queue.length > 0) p.setQueueOpen(false);
        else if (panel !== 'none') closePanel();
        else p.setVideoExpanded(false);
      }
      if (event.key === 'm') p.setMuted(!p.muted);
      if (event.key === 'f') toggleFullscreen(document.documentElement, mediaRef.current);
      if (event.key === 'n' && hasNextItem(p)) void p.next();
      if (event.key === 'p') void p.previous();
      if (event.key >= '0' && event.key <= '9' && p.durationSeconds > 0) {
        p.seek((Number(event.key) / 10) * p.durationSeconds);
      }
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onPointerDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onPointerDown);
    };
  }, [closePanel, expanded, mediaRef, panel]);

  // The queue opened from the now-playing bar: Escape closes it there too. The
  // player's own keys, above, are bound only while it is expanded.
  const queueOverPage = queueShown && !expanded;
  useEffect(() => {
    if (!queueOverPage) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || keyBelongsElsewhere(event.target)) return;
      playbackRef.current.setQueueOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [queueOverPage]);

  // Buffered range for the seek bar. Read from the element rather than the
  // context because the provider does not track it.
  const [bufferedSeconds, setBufferedSeconds] = useState(0);
  useEffect(() => {
    const el = mediaRef.current;
    if (!el || !expanded) return undefined;
    const read = () => {
      const ranges = el.buffered;
      setBufferedSeconds(ranges.length > 0 ? ranges.end(ranges.length - 1) : 0);
    };
    el.addEventListener('progress', read);
    el.addEventListener('timeupdate', read);
    return () => {
      el.removeEventListener('progress', read);
      el.removeEventListener('timeupdate', read);
    };
  }, [expanded, mediaRef]);

  const audios = audioStreams(playback.stream);
  const subs = subtitleStreams(playback.stream);
  const chapters = playback.item?.Chapters ?? playback.stream?.item.Chapters ?? [];
  const subtitleAppearance = useUIStore((state) => state.subtitleAppearance);
  const setSubtitleAppearance = useUIStore((state) => state.setSubtitleAppearance);
  const resetSubtitleAppearance = useUIStore((state) => state.resetSubtitleAppearance);
  const cueCss = useMemo(() => subtitleCueCss(subtitleAppearance, `.${VIDEO_CLASS}`), [subtitleAppearance]);

  const trickplayInfo = useMemo(
    () => pickTrickplayResolution(
      playback.stream?.item ?? playback.item,
      playback.stream?.mediaSource.Id,
      trickplayMaxWidth(),
    ),
    [playback.item, playback.stream],
  );
  const trickplayItemId = playback.stream?.item.Id;
  const trickplaySourceId = playback.stream?.mediaSource.Id;
  const trickplayAt = useCallback(
    (seconds: number) => (trickplayInfo && trickplayItemId
      ? trickplayTileAt(trickplayInfo, trickplayItemId, trickplaySourceId, seconds)
      : null),
    [trickplayInfo, trickplayItemId, trickplaySourceId],
  );

  // The selected text track decides whether appearance controls do anything:
  // libass renders ASS/SSA with the file's own styling, exactly as jellyfin-web
  // does, so ::cue never reaches it.
  const selectedSubFormat = playback.stream?.subtitleTracks
    .find((track) => track.index === playback.subtitleStreamIndex)?.format ?? '';
  const subtitleAppearanceApplies = selectedSubFormat !== 'ass' && selectedSubFormat !== 'ssa';
  const intro = useMemo(
    () => playback.segments.find((segment) => {
      const start = ticksToSeconds(segment.StartTicks);
      const end = ticksToSeconds(segment.EndTicks);
      const type = (segment.Type || '').toLowerCase();
      return (type.includes('intro') || type.includes('recap')) && playback.positionSeconds >= start && playback.positionSeconds < end - 1;
    }),
    [playback.positionSeconds, playback.segments],
  );
  const credits = useMemo(
    () => playback.segments.find((segment) => {
      const start = ticksToSeconds(segment.StartTicks);
      const type = (segment.Type || '').toLowerCase();
      return (type.includes('credit') || type.includes('outro')) && playback.positionSeconds >= start;
    }),
    [playback.positionSeconds, playback.segments],
  );

  const progress = playback.durationSeconds > 0 ? playback.positionSeconds / playback.durationSeconds : 0;
  const mini = isVideo && !expanded && !sheet.present;
  const audioFull = isAudio && expanded;
  const video = playback.stream?.mediaSource.MediaStreams?.find((stream) => stream.Type === 'Video');
  const showChrome = expanded && !locked && (controlsVisible || panel !== 'none' || playback.status !== 'playing');
  const chromeMounted = showChrome || (expanded && !locked && chromeFocused);
  // The centre transport replaces the bottom row's on touch screens. An
  // error's message and Retry take the centre instead: drawn over the
  // transport, a two-line message ran through the skips and Retry sat on Play.
  const centreTransport = coarse && chromeMounted && panel === 'none' && !playback.error;
  const nextItem = isVideo ? playback.queue[playback.index + 1] : undefined;

  useEffect(() => {
    const el = mediaRef.current;
    if (!el) return;
    el.toggleAttribute('data-fill', fill && expanded && isVideo);
  }, [expanded, fill, isVideo, mediaRef]);

  // On a phone, fullscreen for a wide picture turns the screen to landscape
  // and leaving fullscreen lets it rotate freely again. Android Chrome allows
  // the lock only in fullscreen; iOS has no lock and keeps following rotation.
  useEffect(() => {
    if (!expanded || !coarse) return undefined;
    const onFullscreenChange = () => {
      const orientation = screen.orientation as (ScreenOrientation & { lock?: (orientation: string) => Promise<void> }) | undefined;
      if (!orientation) return;
      const el = mediaRef.current;
      if (document.fullscreenElement) {
        if (el && el.videoWidth > el.videoHeight) void orientation.lock?.('landscape').catch(() => undefined);
        return;
      }
      try { orientation.unlock(); } catch { /* not supported here */ }
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, [coarse, expanded, mediaRef]);

  // Double-tap to skip, read off finger taps on the bare surface (pointerup,
  // see the surface). The pointer type is kept from pointerdown for the click
  // that follows, which on iOS reports 'mouse' even for a finger.
  const pointerTypeRef = useRef('mouse');
  const pointerDownRef = useRef<{ x: number; y: number; at: number } | null>(null);
  const suppressClickUntilRef = useRef(0);
  const tapRef = useRef<{ at: number; side: TapSide; chromeBefore: boolean; streak: number } | null>(null);
  const [skipFlash, setSkipFlash] = useState<{ side: 'left' | 'right'; seconds: number; id: number } | null>(null);
  const flashTimerRef = useRef<number | null>(null);
  useEffect(() => () => {
    if (flashTimerRef.current) window.clearTimeout(flashTimerRef.current);
  }, []);

  /**
   * A tap with a finger shows or hides the controls and never touches
   * playback — play/pause is the centre button. Every phone player works this
   * way; pausing on a tap stopped the film whenever the controls happened to
   * be up. Two quick taps on the left or right third skip instead, and each
   * further tap there adds another step, as YouTube and Netflix do.
   */
  const touchTap = (event: React.PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const fraction = rect.width > 0 ? (event.clientX - rect.left) / rect.width : 0.5;
    const side: TapSide = fraction < 1 / 3 ? 'left' : fraction > 2 / 3 ? 'right' : 'middle';
    const now = event.timeStamp;
    const last = tapRef.current;
    const limit = last && last.streak > 0 ? TAP_STREAK_MS : DOUBLE_TAP_MS;
    if (side !== 'middle' && !live && last && last.side === side && now - last.at < limit) {
      const step = side === 'left' ? -skipBack : skipForward;
      playback.skip(step);
      const streak = last.streak + 1;
      tapRef.current = { ...last, at: now, streak };
      // The first tap of the pair toggled the controls; put them back.
      if (streak === 1) {
        if (last.chromeBefore) revealControls();
        else hideControls();
      }
      setSkipFlash({ side, seconds: Math.abs(step) * streak, id: now });
      if (flashTimerRef.current) window.clearTimeout(flashTimerRef.current);
      flashTimerRef.current = window.setTimeout(() => setSkipFlash(null), TAP_STREAK_MS);
      return;
    }
    tapRef.current = { at: now, side, chromeBefore: controlsVisible, streak: 0 };
    if (controlsVisible) hideControls();
    else revealControls();
  };

  // Cue placement still lives entirely in the provider — a second writer here
  // used to overwrite every cue whenever the chrome appeared, which silently
  // made the Raise/Lower control do nothing. What the stage owns is the
  // *measurement*: how much of the video box the bottom chrome covers. The
  // default three-rows-up position does not clear it, whatever the comment here
  // used to claim; on a phone the seek bar is drawn through the last line of
  // the cue, and in landscape through the middle of a two-line one.
  //
  // Reported as pixels off the bottom of the video box rather than as the
  // container's own height, so an open panel (which grows the container
  // upward) lifts the cues past it too.
  const bottomChromeRef = useRef<HTMLDivElement | null>(null);
  const reportChromeObstruction = playback.reportChromeObstruction;
  useEffect(() => {
    const measure = () => {
      const chrome = bottomChromeRef.current;
      const media = mediaRef.current;
      if (!showChrome || !chrome || !media) {
        reportChromeObstruction(0);
        return;
      }
      const video = media.getBoundingClientRect();
      reportChromeObstruction(Math.max(0, video.bottom - chrome.getBoundingClientRect().top));
    };
    measure();
    const chrome = bottomChromeRef.current;
    if (!showChrome || !chrome) return;
    // Rotation, fullscreen and a panel opening all change the height without
    // re-running this effect.
    const observer = new ResizeObserver(measure);
    observer.observe(chrome);
    window.addEventListener('resize', measure);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [mediaRef, panel, reportChromeObstruction, showChrome]);

  // Rendered inline on sm+ and inside the `more` panel below it, so there is
  // one definition of these controls rather than two.
  const secondaryControls = (
    <>
      <Button variant="ghost" size="icon" className="text-white" onClick={playback.toggleShuffle} aria-label="Shuffle" aria-pressed={playback.shuffled}>
        <Shuffle className={playback.shuffled ? 'text-[var(--hpr-amber)]' : undefined} />
      </Button>
      <Button
        variant="ghost"
        size="icon"
        className="text-white"
        onClick={() => playback.setRepeat(playback.repeat === 'RepeatNone' ? 'RepeatAll' : playback.repeat === 'RepeatAll' ? 'RepeatOne' : 'RepeatNone')}
        aria-label={repeatLabel(playback.repeat)}
      >
        {playback.repeat === 'RepeatOne' ? <Repeat1 className="text-[var(--hpr-amber)]" /> : <Repeat className={playback.repeat === 'RepeatAll' ? 'text-[var(--hpr-amber)]' : undefined} />}
      </Button>
      {chapters.length > 0 && (
        <Button variant="ghost" size="sm" className="text-white" onClick={() => setPanel(panel === 'chapters' ? 'none' : 'chapters')}>Chapters</Button>
      )}
      <Button variant="ghost" size="icon" className="text-white" onClick={() => setPanel(panel === 'quality' ? 'none' : 'quality')} aria-label="Quality">
        <Gauge />
      </Button>
      {/* Faster than the broadcast only runs it dry. */}
      {!live && (
        <Button variant="ghost" size="sm" className="text-white" onClick={() => setPanel(panel === 'speed' ? 'none' : 'speed')}>
          {playback.playbackRate}x
        </Button>
      )}
      <Button
        variant="ghost"
        size="icon"
        className="text-white"
        aria-label="Picture in picture"
        onClick={() => {
          const el = mediaRef.current;
          // A browser may refuse either call; nothing to do then.
          if (el && document.pictureInPictureElement) void document.exitPictureInPicture().catch(() => undefined);
          else if (el) void el.requestPictureInPicture?.()?.catch(() => undefined);
        }}
      >
        <PictureInPicture2 />
      </Button>
      <Button
        variant="ghost"
        size="sm"
        className={cn('text-white', fill && 'text-[var(--hpr-amber)]')}
        aria-pressed={fill}
        aria-label="Zoom to fill"
        onClick={() => setFill(!fill)}
      >
        Fill
      </Button>
      <Button variant="ghost" size="sm" className="text-white" onClick={() => setPanel(panel === 'stats' ? 'none' : 'stats')}>Stats</Button>
      {/* No Stop here any more — Close sits in the top bar, on screen the whole
          time the player is open. */}
    </>
  );

  return (
    <>
      <div
        ref={stageRef}
        role={expanded ? 'region' : undefined}
        aria-label={expanded ? 'Video player' : undefined}
        tabIndex={-1}
        data-closing={sheet.exiting || undefined}
        inert={sheet.exiting}
        onAnimationEnd={(event) => {
          if (event.target === event.currentTarget && event.animationName === 'watch-player-out') {
            sheet.finishExit();
          }
        }}
        className={cn(
          // hpr-on-dark: a light palette's accent comes back as picked on the black player.
          'hpr-on-dark overflow-hidden bg-black',
          'outline-none',
          !isVideo && !sheet.present && 'pointer-events-none fixed h-px w-px opacity-0',
          // Sits above the now-playing bar rather than on top of it — at
          // md:bottom-4 it used to cover Pause/Next/Repeat/Queue/Stop.
          mini && 'fixed right-[calc(0.75rem+env(safe-area-inset-right,0px))] bottom-[calc(var(--footer-height)+var(--player-bar-height,0px)+0.75rem)] z-30 h-36 w-64 rounded-xl border shadow-2xl',
          sheet.present && 'hpr-watch-player-enter fixed inset-0 z-[80]',
        )}
      >
        {mini && <root-mark name="mini-player" />}
        <div
          // touch-manipulation: no double-tap zoom eating the double-tap skip.
          className={cn('relative h-full w-full touch-manipulation', (mini || expanded) && 'cursor-pointer')}
          onPointerDown={(event) => {
            pointerTypeRef.current = event.pointerType;
            pointerDownRef.current = { x: event.clientX, y: event.clientY, at: event.timeStamp };
            // A new touch is a new gesture: its click, a quick press of a
            // control included, is not the leftover one being swallowed.
            suppressClickUntilRef.current = 0;
          }}
          onPointerCancel={() => { pointerDownRef.current = null; }}
          // Taps by finger are read here rather than from click. iOS Safari
          // folds a quick double tap into a single click (sometimes with a
          // dblclick, sometimes not), so a click-based double-tap skip only
          // worked on Android. Every touch does produce its own pointerup.
          onPointerUp={(event) => {
            // Anything but a mouse: finger, pen, or an input whose type the
            // browser could not tell (reported as '').
            if (event.pointerType === 'mouse' || !expanded || mini || locked) return;
            const down = pointerDownRef.current;
            pointerDownRef.current = null;
            // A drag or a long press is not a tap.
            if (!down || Math.hypot(event.clientX - down.x, event.clientY - down.y) > TAP_SLOP_PX || event.timeStamp - down.at > TAP_MAX_MS) return;
            const target = event.target as HTMLElement | null;
            // Controls handle their own taps; only the bare surface toggles.
            if (target?.closest('button, a, input, select, label, [data-player-panel]')) return;
            // The click the browser sends after this tap must not land too:
            // iOS hit-tests it after the controls this tap revealed are drawn,
            // so it would press the Pause button that just appeared under the
            // finger.
            suppressClickUntilRef.current = event.timeStamp + TAP_CLICK_SUPPRESS_MS;
            // An open panel takes the tap and nothing else does.
            if (panel !== 'none') {
              setPanel('none');
              return;
            }
            touchTap(event);
          }}
          onClickCapture={(event) => {
            if (event.timeStamp < suppressClickUntilRef.current) {
              event.stopPropagation();
              event.preventDefault();
            }
          }}
          onClick={(event) => {
            if (mini) { playback.setVideoExpanded(true); return; }
            if (!expanded) return;
            // A finger's taps were handled on pointerup.
            if (pointerTypeRef.current !== 'mouse') return;
            // Controls handle their own clicks; only the bare surface toggles.
            if ((event.target as HTMLElement | null)?.closest('button, a, input, select, label')) return;
            // An open panel takes the tap and nothing else does: tapping away
            // used to leave the panel up *and* toggle playback underneath it,
            // so the way out of the subtitle list was to find its button again.
            if (panel !== 'none' && !(event.target as HTMLElement | null)?.closest('[data-player-panel]')) {
              setPanel('none');
              return;
            }
            // A click on a panel's own padding is not a click on the video.
            if ((event.target as HTMLElement | null)?.closest('[data-player-panel]')) return;
            // A mouse click still pauses, as on YouTube and Netflix on a computer.
            if (controlsVisible) playback.togglePause();
            else revealControls();
          }}
        >
          <style>{cueCss}</style>
          <div ref={mediaHost} className="h-full w-full" />
          {/* Portal media keeps its React owner. This surface preserves stage
              click/gesture bubbling independently of the media portal tree. */}
          <div className="absolute inset-0" aria-hidden="true" />

            {waiting && !(centreTransport && showChrome) && (
              <div className="absolute inset-0 flex items-center justify-center text-sm text-white/80">Loading stream…</div>
            )}
            {playback.needsJellyfinConnect ? (
              // Marked as a panel so taps on its blank space neither toggle
              // the hidden controls nor count towards a double-tap skip.
              // Opaque, with only the top bar (Minimize, Close) lifted above it
              // below: at 90% the transport icons showed through the username
              // field, and Close sat under the form, out of reach. The form's
              // inputs take the theme's colours, so the dark ones (the
              // Cinematic skin's) are set here: a light theme typed black text
              // into them, on black.
              <div data-player-panel className="absolute inset-0 z-20 flex items-center justify-center overflow-y-auto bg-black p-6 text-white [color-scheme:dark] [--destructive-text:var(--destructive-on-dark)] [--foreground:#ffffff] [--input:rgb(255_255_255/0.14)] [--muted-foreground:#b3b3b3]">
                <div className="w-full max-w-xs space-y-4">
                  <div className="space-y-1.5 text-center">
                    <p className="text-sm font-medium text-white">Connect your Jellyfin account</p>
                    <p className="text-xs text-white/70">
                      Sign in once so what you watch is recorded on your own account.
                    </p>
                  </div>
                  <JellyfinConnectForm
                    submitLabel="Connect and play"
                    onConnected={() => playback.retryAfterConnect()}
                  />
                </div>
              </div>
            ) : playback.error ? (
              // Above the controls layer so Retry can be pressed, but only the
              // button takes clicks: the controls stay usable around it.
              <div className="pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 p-6 text-center text-sm text-red-300">
                <p>{playback.error}</p>
                {playback.item && (
                  <Button size="sm" variant="secondary" className="pointer-events-auto" onClick={() => playback.retry()}>Retry</Button>
                )}
              </div>
            ) : null}

            {/* Both sit where an open panel grows to, and covered its controls. */}
            {intro && expanded && !locked && panel === 'none' && (
              <Button className="absolute right-[max(1rem,env(safe-area-inset-right))] bottom-36 z-10" onClick={() => playback.skipSegment(intro)}>
                Skip {intro.Type}
              </Button>
            )}
            {credits && nextItem && expanded && !locked && panel === 'none' && (
              <Button variant="secondary" className="absolute right-[max(1rem,env(safe-area-inset-right))] bottom-36 z-10" onClick={() => void playback.next()}>
                {nextItem.Type === 'Episode' ? 'Next episode' : 'Next'}
              </Button>
            )}

            {skipFlash && (
              <div
                key={skipFlash.id}
                aria-hidden="true"
                className={cn(
                  // pb-32 lifts it clear of the centre skip button, which is in
                  // the same spot when the controls are up.
                  'pointer-events-none absolute inset-y-0 z-10 flex w-1/3 items-center justify-center pb-32',
                  skipFlash.side === 'left' ? 'left-0' : 'right-0',
                )}
              >
                <span className="flex items-center gap-1.5 rounded-full bg-black/55 px-3 py-1.5 text-sm font-semibold tabular-nums text-white">
                  {skipFlash.side === 'left' ? <RotateCcw className="size-4" /> : <RotateCw className="size-4" />}
                  {skipFlash.side === 'left' ? '−' : '+'}{skipFlash.seconds} s
                </span>
              </div>
            )}

            {locked && (
              // Takes every touch while locked, so nothing underneath can pause,
              // seek or open the controls. A tap only brings up the way out.
              <div
                className="absolute inset-0 z-30"
                onClick={(event) => { event.stopPropagation(); showUnlock(); }}
              >
                {/* Kept mounted while hidden so keyboard focus, moved here on
                    lock, never drops to <body> when the hint fades. Hidden, it
                    takes no taps: those reach the shield and bring it back. */}
                <div
                  className={cn(
                    'absolute inset-x-0 bottom-[max(1.5rem,env(safe-area-inset-bottom))] flex flex-col items-center gap-1.5 text-white transition-opacity motion-reduce:transition-none',
                    !unlockVisible && 'pointer-events-none opacity-0',
                  )}
                >
                    <button
                      ref={unlockButtonRef}
                      type="button"
                      className="flex size-14 items-center justify-center rounded-full bg-black/55 ring-1 ring-white/30"
                      aria-label="Unlock screen"
                      onClick={(event) => {
                        event.stopPropagation();
                        setLockedFor(null);
                        setUnlockVisible(false);
                        revealControls();
                      }}
                    >
                      <LockOpen className="size-6" />
                    </button>
                    <span className="rounded bg-black/55 px-2 py-0.5 text-xs">Screen locked · tap to unlock</span>
                </div>
              </div>
            )}

            {isVideo && expanded && !locked && !chromeMounted && (
              // Without a pointer there is no tap that brings the controls back.
              <button
                type="button"
                className="sr-only"
                onClick={() => {
                  flushSync(revealControls);
                  chromeRef.current?.querySelector<HTMLElement>('button[aria-label="Pause"]')?.focus({ preventScroll: true });
                }}
              >
                Show controls
              </button>
            )}

            {chromeMounted && (
              <div
                ref={chromeRef}
                onBlur={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget)) setChromeFocused(false);
                }}
                // Pressing anything in the chrome counts as activity and
                // restarts the hide countdown, which is what every streaming
                // player does and what `pointermove` cannot deliver on a
                // touchscreen. `pointerdown` rather than click so the reset
                // lands at the start of the gesture — a scrub or a long press
                // holds the chrome up while the finger is still down.
                onPointerDown={revealControls}
                className={cn(
                  'absolute inset-0 flex flex-col justify-between bg-gradient-to-t from-black/80 via-black/20 to-black/50',
                  !showChrome && 'pointer-events-none opacity-0 [&_*]:pointer-events-none!',
                )}
              >
                {centreTransport && (
                  // First in the chrome so the bars paint over it if a short
                  // landscape screen ever brings them together. Only the
                  // buttons take touches; the gaps stay the bare surface.
                  <div className="pointer-events-none absolute inset-0 flex items-center justify-center gap-10">
                    {!live && (
                      <button
                        type="button"
                        className="pointer-events-auto flex size-14 items-center justify-center rounded-full bg-black/30 text-white active:bg-black/50"
                        onClick={() => playback.skip(-skipBack)}
                        aria-label={`Back ${skipBack} seconds`}
                      >
                        <SkipIcon direction="back" seconds={skipBack} large />
                      </button>
                    )}
                    <button
                      type="button"
                      className="pointer-events-auto flex size-16 items-center justify-center rounded-full bg-black/30 text-white active:bg-black/50"
                      onClick={playback.togglePause}
                      aria-label={transportShowsPlay(playback.status) ? 'Play' : 'Pause'}
                    >
                      {waiting
                        ? <LoaderCircle className="size-9 animate-spin" />
                        : transportShowsPlay(playback.status)
                          ? <Play className="size-9 fill-current" />
                          : <Pause className="size-9 fill-current" />}
                    </button>
                    {!live && (
                      <button
                        type="button"
                        className="pointer-events-auto flex size-14 items-center justify-center rounded-full bg-black/30 text-white active:bg-black/50"
                        onClick={() => playback.skip(skipForward)}
                        aria-label={`Forward ${skipForward} seconds`}
                      >
                        <SkipIcon direction="forward" seconds={skipForward} large />
                      </button>
                    )}
                  </div>
                )}
                {/* The site keeps a single control in the top-left of its
                    player and nothing else up there. Ours is Minimize rather
                    than its Back, so it keeps the chevron that says so — but it
                    sits in the same corner, and the title moved down into the
                    control row. A phone has no room for a centred title there,
                    so it stays up here beside the button. */}
                <div className={cn(playback.needsJellyfinConnect && 'relative z-30', 'flex items-start gap-3 pt-[max(1rem,calc(env(safe-area-inset-top)+var(--ios-app-top-drop,0px)))] pr-[max(1rem,env(safe-area-inset-right))] pb-4 pl-[max(1rem,env(safe-area-inset-left))] md:pr-[max(2rem,env(safe-area-inset-right))] md:pl-[max(2rem,env(safe-area-inset-left))]')}>
                  <Button variant="ghost" size="icon" className="shrink-0 text-white" onClick={() => playback.setVideoExpanded(false)} aria-label="Minimize player">
                    <ChevronDown />
                  </Button>
                  {/* Minimize and Close are different things and the player
                      needs both up here. Minimize keeps playing in the corner;
                      this ends playback and puts the page back. It used to
                      exist only as an X buried in the gear panel, three taps
                      from the surface, which is not where anyone looks for the
                      way out of a full-screen player. */}
                  <Button
                    variant="ghost"
                    size="icon"
                    className="shrink-0 text-white"
                    onClick={() => { void playback.stop(); returnFocusFromRemoved(); }}
                    aria-label="Close player"
                    title="Close player"
                  >
                    <X />
                  </Button>
                  <div className="min-w-0 md:hidden">
                    <p className="truncate text-lg font-semibold text-white">{playback.item?.Name}</p>
                    <p className="truncate text-xs text-white/70">
                      {playback.item?.SeriesName
                        ? `${playback.item.SeriesName} · S${playback.item.ParentIndexNumber ?? 0}E${playback.item.IndexNumber ?? 0}`
                        : playback.item?.ProductionYear}
                    </p>
                  </div>
                  {coarse && playback.item && (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="ml-auto shrink-0 text-white"
                      aria-label="Lock screen"
                      title="Lock screen"
                      onClick={() => {
                        setPanel('none');
                        setLockedFor(playback.item?.Id ?? null);
                        showUnlock();
                      }}
                    >
                      <Lock />
                    </Button>
                  )}
                </div>

                <div ref={bottomChromeRef} className="space-y-2 pt-4 pr-[max(1rem,env(safe-area-inset-right))] pb-[max(1rem,env(safe-area-inset-bottom))] pl-[max(1rem,env(safe-area-inset-left))] md:pr-[max(2rem,env(safe-area-inset-right))] md:pl-[max(2rem,env(safe-area-inset-left))]">
                  {/* Panels sit above the scrubber, which is the top row. */}
                  {panel === 'more' && (
                    <Panel>
                      <div className="flex flex-wrap items-center gap-1">{secondaryControls}</div>
                      {!live && (
                        <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-white/10 px-2 pt-2 text-xs text-white/70">
                          <label className="flex items-center gap-1.5">
                            Skip back
                            <select className={PANEL_SELECT_CLASS} value={skipBack} onChange={(event) => setSkipBack(Number(event.target.value))}>
                              {SKIP_LENGTH_OPTIONS.map((seconds) => <option key={seconds} value={seconds}>{seconds} s</option>)}
                            </select>
                          </label>
                          <label className="flex items-center gap-1.5">
                            Skip forward
                            <select className={PANEL_SELECT_CLASS} value={skipForward} onChange={(event) => setSkipForward(Number(event.target.value))}>
                              {SKIP_LENGTH_OPTIONS.map((seconds) => <option key={seconds} value={seconds}>{seconds} s</option>)}
                            </select>
                          </label>
                        </div>
                      )}
                    </Panel>
                  )}
                  {panel === 'subs' && (
                    <Panel>
                      {/* One panel for both, as on Netflix: audio was two taps
                          away behind the gear. */}
                      {audios.length > 1 && (
                        <>
                          <p className="px-3 pt-1 text-[11px] font-medium tracking-wide text-white/50 uppercase">Audio</p>
                          <PanelChoices label="Audio">
                            {audios.map((stream) => (
                              <PanelButton
                                key={stream.Index}
                                active={stream.Index === playback.audioStreamIndex}
                                onClick={() => void playback.setAudioStream(stream.Index ?? -1)}
                              >
                                {stream.DisplayTitle || stream.Language || `Audio ${stream.Index}`}
                              </PanelButton>
                            ))}
                          </PanelChoices>
                          <p className="mt-1 border-t border-white/10 px-3 pt-2 text-[11px] font-medium tracking-wide text-white/50 uppercase">Subtitles</p>
                        </>
                      )}
                      <PanelChoices label="Subtitles">
                        <PanelButton active={playback.subtitleStreamIndex == null || playback.subtitleStreamIndex < 0} onClick={() => void playback.setSubtitleStream(-1)}>Off</PanelButton>
                        {subs.map((stream) => (
                          <PanelButton
                            key={stream.Index}
                            active={stream.Index === playback.subtitleStreamIndex}
                            onClick={() => void playback.setSubtitleStream(stream.Index ?? -1)}
                          >
                            {stream.DisplayTitle || stream.Language || `Subtitle ${stream.Index}`}
                          </PanelButton>
                        ))}
                      </PanelChoices>
                      <div className="mt-2 flex items-center justify-between gap-2 px-2 py-1 text-xs text-white/80">
                        <span>Delay {playback.subtitleOffsetSeconds.toFixed(1)}s</span>
                        <span className="flex gap-1">
                          <button type="button" className="rounded bg-white/10 px-2 py-1" onClick={() => playback.setSubtitleOffset(playback.subtitleOffsetSeconds - 0.5)}>-0.5</button>
                          <button type="button" className="rounded bg-white/10 px-2 py-1" onClick={() => playback.setSubtitleOffset(0)}>Reset</button>
                          <button type="button" className="rounded bg-white/10 px-2 py-1" onClick={() => playback.setSubtitleOffset(playback.subtitleOffsetSeconds + 0.5)}>+0.5</button>
                        </span>
                      </div>
                      <SubtitleAppearanceControls
                        appearance={subtitleAppearance}
                        onChange={setSubtitleAppearance}
                        onReset={resetSubtitleAppearance}
                        disabled={!subtitleAppearanceApplies}
                      />
                    </Panel>
                  )}
                  {panel === 'chapters' && (
                    <Panel>
                      {chapters.map((chapter, chapterIndex) => (
                        <PanelButton
                          key={`${chapter.StartPositionTicks}-${chapterIndex}`}
                          onClick={() => playback.seek(ticksToSeconds(chapter.StartPositionTicks))}
                        >
                          {chapter.Name || `Chapter ${chapterIndex + 1}`} · {formatClock(ticksToSeconds(chapter.StartPositionTicks))}
                        </PanelButton>
                      ))}
                    </Panel>
                  )}
                  {panel === 'quality' && (
                    <Panel>
                      <p className="px-3 py-2 text-xs text-white/60">Current ceiling: {(playback.effectiveMaxBitrate / 1_000_000).toFixed(1)} Mbps</p>
                      <PanelChoices label="Quality">
                        {bitrateOptions().map((option) => (
                          <PanelButton
                            key={option.value}
                            active={(option.value === 0 && playback.maxBitrate === 0) || option.value === playback.maxBitrate}
                            onClick={() => void playback.setMaxBitrate(option.value)}
                          >
                            {option.label}
                          </PanelButton>
                        ))}
                      </PanelChoices>
                    </Panel>
                  )}
                  {panel === 'speed' && (
                    <Panel>
                      <PanelChoices label="Speed">
                        {[0.5, 0.75, 1, 1.25, 1.5, 1.75, 2].map((rate) => (
                          <PanelButton key={rate} active={playback.playbackRate === rate} onClick={() => playback.setPlaybackRate(rate)}>
                            {rate}x
                          </PanelButton>
                        ))}
                      </PanelChoices>
                    </Panel>
                  )}
                  {panel === 'stats' && playback.stream && (
                    <Panel>
                      <p className="px-3 py-2 text-xs text-white/80">
                        {playMethodLabel(playback.stream.playMethod)}
                        {video ? ` · ${video.Codec?.toUpperCase()} ${video.Width}×${video.Height}` : ''}
                        {playback.stream.mediaSource.Container ? ` · ${playback.stream.mediaSource.Container}` : ''}
                        {playback.stream.mediaSource.Bitrate ? ` · ${Math.round(playback.stream.mediaSource.Bitrate / 1000)} kbps` : ''}
                      </p>
                    </Panel>
                  )}
                  {/* Reference order: the bar first, then the controls beneath
                      it. The site puts its scrubber above the control row with
                      the clock at the bar's end; ours used to sit under the
                      controls with the times on a third row of their own.
                      The site shows remaining only — elapsed is kept here
                      because dropping a readout is a loss, not a restyle. */}
                  {live ? (
                    <div className="pb-1 text-white md:pb-8"><LiveBadge /></div>
                  ) : (
                    <div className="flex items-center gap-3 pb-1 text-[11px] tabular-nums text-white/70 md:pb-8">
                      <span>{formatClock(playback.positionSeconds)}</span>
                      <div className="min-w-0 flex-1">
                        <SeekBar
                          positionSeconds={playback.positionSeconds}
                          durationSeconds={playback.durationSeconds}
                          // Counted from where a progressive transcode was started, as the position is.
                          bufferedSeconds={bufferedSeconds > 0 ? bufferedSeconds + ticksToSeconds(playback.stream?.transcodingOffsetTicks) : 0}
                          chapters={chapters}
                          onSeek={playback.seek}
                          trickplayAt={trickplayAt}
                        />
                      </div>
                      <span>
                        {playback.durationSeconds > 0
                          ? `-${formatClock(Math.max(0, playback.durationSeconds - playback.positionSeconds))}`
                          : formatClock(playback.durationSeconds)}
                      </span>
                    </div>
                  )}

                  {/* Eight buttons need ~324px with the roomy gaps; tighter gaps on
                      phones keep the gear on screen at 344px. */}
                  <div className="flex items-center justify-between gap-1 sm:gap-2">
                    <div className="flex items-center gap-0.5 sm:gap-1">
                      {/* On a touch screen these three are the centre buttons. */}
                      {!coarse && !live && (
                        <Button variant="ghost" size="icon" className="text-white" onClick={() => playback.skip(-skipBack)} aria-label={`Back ${skipBack} seconds`}>
                          <SkipIcon direction="back" seconds={skipBack} />
                        </Button>
                      )}
                      {!coarse && (
                        <Button
                          variant="ghost"
                          size="icon-lg"
                          className="text-white"
                          onClick={playback.togglePause}
                          aria-label={transportShowsPlay(playback.status) ? 'Play' : 'Pause'}
                        >
                          {transportShowsPlay(playback.status)
                            ? <Play className="size-7 fill-current" />
                            : <Pause className="size-7 fill-current" />}
                        </Button>
                      )}
                      {!coarse && !live && (
                        <Button variant="ghost" size="icon" className="text-white" onClick={() => playback.skip(skipForward)} aria-label={`Forward ${skipForward} seconds`}>
                          <SkipIcon direction="forward" seconds={skipForward} />
                        </Button>
                      )}
                      <Button variant="ghost" size="icon" className="text-white" onClick={() => playback.setMuted(!playback.muted)} aria-label={playback.muted ? 'Unmute' : 'Mute'}>
                        {playback.muted || playback.volume === 0 ? <VolumeX /> : <Volume2 />}
                      </Button>
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.01}
                        value={playback.muted ? 0 : playback.volume}
                        aria-label="Volume"
                        className="hidden w-20 accent-[var(--hpr-amber)] sm:block"
                        onChange={(event) => {
                          playback.setMuted(false);
                          playback.setVolume(Number(event.target.value));
                        }}
                      />
                    </div>
                    {/* The site centres the title in its control row rather than
                        parking it in a top corner. Desktop only: on a phone the
                        two clusters already fill the row, so the top bar keeps
                        the title there instead. */}
                    <p className="hidden min-w-0 flex-1 truncate px-4 text-center text-sm text-white/90 md:block">
                      {playback.item?.SeriesName ? (
                        <>
                          <span className="font-semibold">{playback.item.SeriesName}</span>
                          <span className="text-white/60">
                            {` S${playback.item.ParentIndexNumber ?? 0}E${playback.item.IndexNumber ?? 0} `}
                          </span>
                          {playback.item.Name}
                        </>
                      ) : (
                        <span className="font-semibold">{playback.item?.Name}</span>
                      )}
                    </p>
                    <div className="flex items-center justify-end gap-0.5 sm:gap-1">
                      {nextItem && (
                        <Button
                          variant="ghost"
                          size="icon"
                          className="text-white"
                          onClick={() => void playback.next()}
                          aria-label={nextItem.Type === 'Episode' ? 'Next episode' : 'Next'}
                          title={nextItem.Type === 'Episode' ? 'Next episode' : 'Next'}
                        >
                          <SkipForward />
                        </Button>
                      )}
                      <Button
                        variant="ghost"
                        size="icon"
                        className="text-white"
                        onClick={() => setPanel(panel === 'subs' ? 'none' : 'subs')}
                        aria-label={audios.length > 1 ? 'Audio and subtitles' : 'Subtitles'}
                      >
                        <Subtitles />
                      </Button>
                      <Button variant="ghost" size="icon" className="text-white" aria-expanded={playback.queueOpen} onClick={() => playback.setQueueOpen(!playback.queueOpen)} aria-label="Queue">
                        {isVideo ? <ListVideo /> : <ListMusic />}
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="text-white"
                        // Named for what it does next, as Play/Pause and Mute are.
                        aria-label={fullscreen ? 'Exit fullscreen' : 'Fullscreen'}
                        onClick={() => toggleFullscreen(document.documentElement, mediaRef.current)}
                      >
                        {fullscreen ? <Minimize /> : <Maximize />}
                      </Button>
                      {/* Everything low-frequency lives behind one gear, on every
                          breakpoint — twelve inline controls was a debug toolbar. */}
                      <Button
                        variant="ghost"
                        size="icon"
                        className="text-white"
                        aria-label="Player settings"
                        aria-expanded={panel === 'more'}
                        onClick={() => setPanel(panel === 'more' ? 'none' : 'more')}
                      >
                        <Settings />
                      </Button>
                    </div>
                  </div>

                </div>
              </div>
            )}

            {mini && (
              <div className="absolute inset-x-0 bottom-0 flex items-center justify-between gap-1 bg-black/70 p-1">
                <Button aria-label={transportShowsPlay(playback.status) ? 'Play' : 'Pause'} variant="ghost" size="icon-xs" className="text-white" onClick={(event) => { event.stopPropagation(); playback.togglePause(); }}>
                  {transportShowsPlay(playback.status) ? <Play className="fill-current" /> : <Pause className="fill-current" />}
                </Button>
                {live ? (
                  <LiveBadge className="flex-1 justify-center text-white" />
                ) : (
                  <div className="h-0.5 flex-1 rounded bg-white/20">
                    <div className="h-full rounded bg-[var(--hpr-seek)]" style={{ width: `${progress * 100}%` }} />
                  </div>
                )}
                <Button aria-label="Stop playback" variant="ghost" size="icon-xs" className="text-white" onClick={(event) => { event.stopPropagation(); void playback.stop(); returnFocusFromRemoved(); }}>
                  <X />
                </Button>
              </div>
            )}
          </div>
        </div>

      {audioFull && playback.item && (
        <div ref={audioRef} role="region" aria-label="Music player" tabIndex={-1} className="fixed inset-0 z-[80] flex flex-col bg-background outline-none">
          <div className="flex items-center justify-between p-4 pt-[max(1rem,calc(env(safe-area-inset-top)+var(--ios-app-top-drop,0px)))]">
            <Button variant="ghost" size="icon" onClick={() => playback.setVideoExpanded(false)} aria-label="Minimize">
              <ChevronDown />
            </Button>
            <p className="text-sm text-muted-foreground">Now playing</p>
            <Button variant="ghost" size="icon" onClick={() => { void playback.stop(); returnFocusFromRemoved(); }} aria-label="Stop">
              <X />
            </Button>
          </div>
          <div className="flex flex-1 flex-col items-center justify-center gap-6 px-6">
            <div className="relative aspect-square w-64 overflow-hidden rounded-2xl bg-muted shadow-xl sm:w-80">
              {jellyfinPosterUrl(playback.item, 600) && (
                <FadeInImage src={jellyfinPosterUrl(playback.item, 600)!} alt="" fill sizes="320px" unoptimized className="object-cover" />
              )}
            </div>
            <div className="w-full max-w-md text-center">
              <p className="text-xl font-semibold">{playback.item.Name}</p>
              <p className="text-sm text-muted-foreground">{playback.item.Artists?.join(', ') || playback.item.AlbumArtist}</p>
            </div>
            {live ? (
              <LiveBadge />
            ) : (
              <div className="w-full max-w-md space-y-2">
                <SeekBar
                  bare
                  positionSeconds={playback.positionSeconds}
                  durationSeconds={playback.durationSeconds}
                  onSeek={playback.seek}
                />
                <div className="flex justify-between text-[11px] text-muted-foreground">
                  <span>{formatClock(playback.positionSeconds)}</span>
                  <span>{formatClock(playback.durationSeconds)}</span>
                </div>
              </div>
            )}
            <div className="flex items-center gap-3">
              <Button variant="ghost" size="icon" onClick={playback.toggleShuffle} aria-label="Shuffle" aria-pressed={playback.shuffled}>
                <Shuffle className={playback.shuffled ? 'text-[var(--hpr-amber)]' : undefined} />
              </Button>
              <Button variant="ghost" size="icon" onClick={() => void playback.previous()} aria-label="Previous"><SkipBack /></Button>
              <Button size="icon-lg" onClick={playback.togglePause} aria-label={transportShowsPlay(playback.status) ? 'Play' : 'Pause'}>
                {transportShowsPlay(playback.status) ? <Play className="fill-current" /> : <Pause />}
              </Button>
              <Button variant="ghost" size="icon" onClick={() => void playback.next()} disabled={!hasNextItem(playback)} aria-label="Next"><SkipForward /></Button>
              {/* The now-playing bar drops Repeat on a phone, so it has to be here. */}
              <Button
                variant="ghost"
                size="icon"
                onClick={() => playback.setRepeat(playback.repeat === 'RepeatNone' ? 'RepeatAll' : playback.repeat === 'RepeatAll' ? 'RepeatOne' : 'RepeatNone')}
                aria-label={repeatLabel(playback.repeat)}
              >
                {playback.repeat === 'RepeatOne' ? <Repeat1 className="text-[var(--hpr-amber)]" /> : <Repeat className={playback.repeat === 'RepeatAll' ? 'text-[var(--hpr-amber)]' : undefined} />}
              </Button>
              <Button variant="ghost" size="icon" onClick={() => playback.setQueueOpen(true)} aria-label="Queue"><ListMusic /></Button>
            </div>
            <AudioLyrics itemId={playback.item.Id} positionSeconds={playback.positionSeconds} />
          </div>
        </div>
      )}

      {playback.queueOpen && playback.queue.length > 0 && (
        <QueuePanel
          queue={playback.queue}
          index={playback.index}
          onPick={(next) => void playback.playQueueIndex(next)}
          onClose={() => playback.setQueueOpen(false)}
        />
      )}
    </>
  );
}

function AudioLyrics({ itemId, positionSeconds }: { itemId: string; positionSeconds: number }) {
  const query = useQuery({
    queryKey: queryKeys.jellyfinLyrics(itemId),
    queryFn: jsonFetcher<LyricsResponse>(`/api/jellyfin/catalog/lyrics?itemId=${encodeURIComponent(itemId)}`),
  });
  const lines = useMemo(() => normalizeJellyfinLyrics(query.data?.lyrics), [query.data?.lyrics]);
  const active = activeLyricIndex(lines, positionSeconds);
  const boxRef = useRef<HTMLDivElement>(null);
  // The box shows about nine lines: keep the one being sung in its middle.
  useEffect(() => {
    const box = boxRef.current;
    const line = box?.children[active] as HTMLElement | undefined;
    if (box && line) box.scrollTop = line.offsetTop - (box.clientHeight - line.offsetHeight) / 2;
  }, [active, lines]);
  if (lines.length === 0) return null;
  return (
    <div ref={boxRef} className="relative max-h-48 w-full max-w-md overflow-y-auto text-center">
      {lines.map((line, index) => (
        <p
          key={`${line.text}-${index}`}
          className={cn(
            'py-0.5 text-sm transition-colors',
            index === active ? 'font-semibold text-foreground' : 'text-muted-foreground',
          )}
        >
          {line.text}
        </p>
      ))}
    </div>
  );
}

/**
 * Seek bar that previews while you drag and commits once on release.
 *
 * Binding `value` straight to the live position made the thumb fight playback
 * mid-drag, and because React maps range `onChange` to the `input` event, every
 * intermediate value used to call `seek()` — which on a non-HLS transcode is a
 * full stopEncodings + PlaybackInfo + restart cycle per drag step.
 */
export function SeekBar({
  positionSeconds,
  durationSeconds,
  onSeek,
  trickplayAt,
  bufferedSeconds = 0,
  chapters = [],
  bare = false,
}: {
  positionSeconds: number;
  durationSeconds: number;
  onSeek: (seconds: number) => void;
  trickplayAt?: (seconds: number) => TrickplayTile | null;
  bufferedSeconds?: number;
  chapters?: Array<{ Name?: string; StartPositionTicks?: number }>;
  /** Audio player uses the plain native control; video draws its own track. */
  bare?: boolean;
}) {
  const [dragSeconds, setDragSeconds] = useState<number | null>(null);
  const [previewSeconds, setPreviewSeconds] = useState<number | null>(null);
  const dragRef = useRef<number | null>(null);
  // Whether a pointer or key is still holding the thumb.
  const heldRef = useRef(false);
  const max = durationSeconds > 0 ? durationSeconds : 1;
  const value = Math.min(dragSeconds ?? positionSeconds, max);

  const commit = useCallback(() => {
    heldRef.current = false;
    const pending = dragRef.current;
    dragRef.current = null;
    setDragSeconds(null);
    setPreviewSeconds(null);
    if (pending != null) onSeek(pending);
  }, [onSeek]);

  useEffect(() => {
    if (dragSeconds == null) return undefined;
    // The pointer can be released outside the input; still commit.
    window.addEventListener('pointerup', commit);
    window.addEventListener('pointercancel', commit);
    return () => {
      window.removeEventListener('pointerup', commit);
      window.removeEventListener('pointercancel', commit);
    };
  }, [commit, dragSeconds]);

  const hoverPreview = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!trickplayAt || dragRef.current != null || event.pointerType === 'touch') return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width === 0) return;
    const fraction = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
    setPreviewSeconds(fraction * max);
  };

  const bubbleSeconds = dragSeconds ?? previewSeconds;
  const tile = trickplayAt && bubbleSeconds != null ? trickplayAt(bubbleSeconds) : null;

  return (
    <div
      className="relative"
      onPointerMove={hoverPreview}
      onPointerLeave={() => { if (dragRef.current == null) setPreviewSeconds(null); }}
    >
      {bubbleSeconds != null && (tile || dragSeconds != null) && (
        <div
          className="pointer-events-none absolute bottom-full z-10 mb-2 -translate-x-1/2"
          style={{ left: `${Math.min(92, Math.max(8, (bubbleSeconds / max) * 100))}%` }}
        >
          {tile && (
            <div
              className="overflow-hidden rounded border border-white/20 bg-black shadow-lg"
              style={{
                width: tile.width,
                height: tile.height,
                backgroundImage: `url('${tile.url}')`,
                backgroundPositionX: `${tile.offsetX}px`,
                backgroundPositionY: `${tile.offsetY}px`,
              }}
            />
          )}
          <p className="mt-1 rounded bg-black/80 px-1.5 py-0.5 text-center text-[11px] tabular-nums text-white">
            {formatClock(bubbleSeconds)}
          </p>
        </div>
      )}
      <span className={cn('relative block', bare ? '' : 'h-4')}>
        {!bare && (
          <>
            <span className="pointer-events-none absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 overflow-hidden rounded-full bg-white/25">
              <span
                className="absolute inset-y-0 left-0 bg-white/40"
                style={{ width: `${Math.min(100, (bufferedSeconds / max) * 100)}%` }}
              />
              <span
                className="absolute inset-y-0 left-0 bg-[var(--hpr-seek)]"
                style={{ width: `${Math.min(100, (value / max) * 100)}%` }}
              />
            </span>
            {chapters.map((chapter, chapterIndex) => {
              const at = ticksToSeconds(chapter.StartPositionTicks);
              if (at <= 0 || at >= max) return null;
              return (
                <span
                  key={`${chapter.StartPositionTicks}-${chapterIndex}`}
                  aria-hidden
                  className="pointer-events-none absolute top-1/2 h-2 w-px -translate-y-1/2 bg-white/70"
                  style={{ left: `${(at / max) * 100}%` }}
                />
              );
            })}
            <span
              aria-hidden
              className={cn(
                'pointer-events-none absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[var(--hpr-seek)] shadow transition-[width,height] motion-reduce:transition-none',
                dragSeconds != null ? 'size-4' : 'size-3',
              )}
              style={{ left: `${Math.min(100, (value / max) * 100)}%` }}
            />
          </>
        )}
        <input
          type="range"
          min={0}
          max={max}
          step={0.1}
          value={value}
          aria-label="Seek"
          aria-valuetext={formatClock(value)}
          className={cn(
            'w-full',
            bare
              ? 'accent-[var(--hpr-seek)]'
              // The look stays a 16px row; on touch the invisible hit area is
              // 32px tall, centred on it, so a finger finds the bar.
              : 'absolute inset-x-0 top-1/2 h-full -translate-y-1/2 cursor-pointer appearance-none bg-transparent pointer-coarse:h-8 [&::-moz-range-thumb]:size-3 [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:bg-transparent [&::-webkit-slider-thumb]:size-3 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:bg-transparent',
          )}
          onPointerDown={() => { heldRef.current = true; }}
          onKeyDown={() => { heldRef.current = true; }}
          onChange={(event) => {
            const next = Number(event.target.value);
            dragRef.current = next;
            setDragSeconds(next);
            // iOS sets a tapped slider's value after pointerup, so nothing is
            // left to release: the preview stuck, and the next touch seeked to
            // this tap's position instead of its own.
            if (!heldRef.current) commit();
          }}
          onPointerUp={commit}
          onPointerCancel={commit}
          onKeyUp={commit}
          onBlur={commit}
        />
      </span>
    </div>
  );
}

/**
 * Mirrors jellyfin-web's subtitle appearance settings. Disabled for ASS/SSA,
 * where libass owns the styling and ::cue is never consulted.
 */
function SubtitleAppearanceControls({
  appearance,
  onChange,
  onReset,
  disabled,
}: {
  appearance: SubtitleAppearance;
  onChange: (patch: Partial<SubtitleAppearance>) => void;
  onReset: () => void;
  disabled: boolean;
}) {
  const selectClass = 'rounded bg-white/10 px-1.5 py-1 text-xs text-white disabled:opacity-40 [&>option]:text-black';
  return (
    <div className="mt-2 space-y-1.5 border-t border-white/10 px-2 pt-2">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-white/80">Appearance</span>
        <button type="button" className="rounded bg-white/10 px-2 py-0.5 text-[11px] text-white disabled:opacity-40" onClick={onReset} disabled={disabled}>
          Reset
        </button>
      </div>
      {disabled && (
        <p className="text-[11px] text-white/50">
          This track is ASS/SSA — libass renders its built-in styling, same as Jellyfin Web.
        </p>
      )}
      <div className="grid grid-cols-2 gap-1.5">
        <label className="flex flex-col gap-0.5 text-[11px] text-white/60">
          Size
          <select className={selectClass} value={appearance.textSize} disabled={disabled} onChange={(e) => onChange({ textSize: e.target.value as SubtitleTextSize })}>
            {TEXT_SIZES.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-0.5 text-[11px] text-white/60">
          Font
          <select className={selectClass} value={appearance.font} disabled={disabled} onChange={(e) => onChange({ font: e.target.value as SubtitleFont })}>
            {SUBTITLE_FONTS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-0.5 text-[11px] text-white/60">
          Edge
          <select className={selectClass} value={appearance.dropShadow} disabled={disabled} onChange={(e) => onChange({ dropShadow: e.target.value as SubtitleDropShadow })}>
            {DROP_SHADOWS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-0.5 text-[11px] text-white/60">
          Background
          <select className={selectClass} value={appearance.textBackground} disabled={disabled} onChange={(e) => onChange({ textBackground: e.target.value })}>
            {TEXT_BACKGROUNDS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </label>
      </div>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] text-white/60">Colour</span>
        <span className="flex gap-1">
          {TEXT_COLORS.map((color) => (
            <button
              key={color}
              type="button"
              aria-label={`Subtitle colour ${color}`}
              aria-pressed={appearance.textColor === color}
              disabled={disabled}
              onClick={() => onChange({ textColor: color })}
              className={cn(
                'size-5 rounded border disabled:opacity-40',
                appearance.textColor === color ? 'border-[var(--hpr-amber)]' : 'border-white/30',
              )}
              style={{ backgroundColor: color }}
            />
          ))}
        </span>
      </div>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] text-white/60">Position {appearance.verticalPosition}</span>
        <span className="flex gap-1">
          <button type="button" className="rounded bg-white/10 px-2 py-0.5 text-[11px] text-white disabled:opacity-40" disabled={disabled} onClick={() => onChange({ verticalPosition: Math.max(-16, appearance.verticalPosition - 1) })}>Lower</button>
          <button type="button" className="rounded bg-white/10 px-2 py-0.5 text-[11px] text-white disabled:opacity-40" disabled={disabled} onClick={() => onChange({ verticalPosition: Math.min(16, appearance.verticalPosition + 1) })}>Raise</button>
        </span>
      </div>
      <p className="pb-1 text-center text-[11px]" style={{ color: appearance.textColor, backgroundColor: appearance.textBackground }}>
        Preview subtitle text
      </p>
    </div>
  );
}

const PANEL_SELECT_CLASS = 'rounded bg-white/10 px-1.5 py-1 text-xs text-white [&>option]:text-black';

/** A circular arrow with the skip length inside, as streaming players draw it. */
function SkipIcon({ direction, seconds, large = false }: { direction: 'back' | 'forward'; seconds: number; large?: boolean }) {
  const Arrow = direction === 'back' ? RotateCcw : RotateCw;
  return (
    <span className={cn('relative inline-flex items-center justify-center', large ? 'size-9' : 'size-6')} aria-hidden="true">
      <Arrow className="size-full" strokeWidth={1.75} />
      <span className={cn('absolute inset-0 flex items-center justify-center pt-px font-semibold tabular-nums', large ? 'text-[11px]' : 'text-[8px]')}>
        {seconds}
      </span>
    </span>
  );
}

function Panel({ children }: { children: React.ReactNode }) {
  return (
    <div
      // Marks the panel for the surface tap handler, which dismisses whatever
      // panel is open when the tap lands anywhere but inside one.
      data-player-panel
      // Its own dark frosted surface, not the app's `.app-glass-overlay`: the
      // player is dark in every theme, and Liquid Glass's light material (or
      // the opaque light surface it falls back to) put the panel's white text
      // on near-white.
      className="max-h-48 overflow-y-auto rounded-lg border border-white/10 bg-black/75 p-2 backdrop-blur-xl"
    >
      <div className="flex flex-col gap-1">{children}</div>
    </div>
  );
}

/** A panel's pick-one list (audio, subtitles, quality, speed), as the app's
 *  other pickers mark theirs: a radio group whose picked row says so, not
 *  only by its colour.
 *
 *  The arrow keys move focus without picking, and Space or Enter picks: a pick
 *  of audio or quality restarts the stream, which arrowing past three tracks
 *  would do three times. */
function PanelChoices({ label, children }: { label: string; children: React.ReactNode }) {
  return <RadioGroup label={label} arrowsPick={false} className="flex flex-col gap-1">{children}</RadioGroup>;
}

/** A row in a panel: a radio in a PanelChoices list (`active` given), else a
 *  plain action (a chapter). */
function PanelButton({ active, onClick, children }: { active?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      role={active === undefined ? undefined : 'radio'}
      aria-checked={active}
      onClick={onClick}
      className={cn(
        'rounded-md px-3 py-2 text-left text-sm',
        active ? 'bg-[var(--hpr-amber)] text-[var(--hpr-ink)]' : 'text-white hover:bg-white/10',
      )}
    >
      {children}
    </button>
  );
}
