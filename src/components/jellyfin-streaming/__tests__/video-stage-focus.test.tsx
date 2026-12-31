// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ playback: {} as Record<string, unknown>, media: { current: null as HTMLVideoElement | null } }));
vi.mock('next/dynamic', () => ({ default: () => () => null }));
vi.mock('@/components/jellyfin-streaming/playback-provider', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/jellyfin-streaming/playback-provider')>()),
  useJellyfinPlayback: () => state.playback,
  useJellyfinMediaRef: () => state.media,
}));

import { VideoStage } from '../video-stage';

const client = new QueryClient();
const mediaContainer = document.createElement('div');
const spies = Object.fromEntries([
  'togglePause', 'skip', 'seek', 'setVolume', 'setMuted', 'next', 'previous', 'stop', 'setVideoExpanded', 'setQueueOpen',
  'reportChromeObstruction',
].map((name) => [name, vi.fn()]));

function stage(overrides: Record<string, unknown> = {}) {
  state.playback = {
    item: { Id: 'item1', Name: 'Movie', Type: 'Movie', MediaType: 'Video' },
    stream: null, status: 'playing', error: null, needsJellyfinConnect: false,
    positionSeconds: 10, durationSeconds: 100, playbackRate: 1, volume: 0.5, muted: false,
    repeat: 'off', shuffled: false, queue: [], queueOpen: false, index: 0, playQueueIndex: 0,
    segments: [], subtitleStreamIndex: null, audioStreamIndex: null, subtitleOffsetSeconds: 0,
    maxBitrate: null, effectiveMaxBitrate: null, videoExpanded: true, ...spies, ...overrides,
  };
  return (
    <QueryClientProvider client={client}>
      <div data-testid="page"><main id="main"><button type="button">Play movie</button></main></div>
      <VideoStage mediaContainer={mediaContainer} />
    </QueryClientProvider>
  );
}
const idle = () => act(() => vi.advanceTimersByTime(4000));

beforeEach(() => {
  vi.useFakeTimers();
  state.media.current = null;
  vi.clearAllMocks();
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {},
  }));
  vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 404 })));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('focus in the full-screen player', () => {
  it('starts in the player, with the page behind out of reach, and goes back once it closes', () => {
    const { rerender } = render(stage({ videoExpanded: false, status: 'idle', item: null }));
    const opener = screen.getByRole('button', { name: 'Play movie' });
    opener.focus();

    rerender(stage());
    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Video player' }));
    expect(screen.getByTestId('page').inert).toBe(true);

    rerender(stage({ videoExpanded: false, status: 'idle', item: null }));
    expect(screen.getByTestId('page').inert).toBe(false);
    expect(document.activeElement).toBe(opener);
  });

  it('stays on its button when the controls hide', () => {
    render(stage());
    const mute = screen.getByRole('button', { name: 'Mute' });
    mute.focus();
    idle();
    expect(document.activeElement).toBe(mute);
    expect(mute.closest('.opacity-0')).not.toBeNull();
    fireEvent.keyDown(mute, { key: 'Shift' });
    expect(mute.closest('.opacity-0')).toBeNull();
  });

  it('has a button to bring the controls back for someone who cannot tap the picture', () => {
    render(stage());
    expect(screen.queryByRole('button', { name: 'Show controls' })).toBeNull();
    idle();
    expect(screen.queryByRole('button', { name: 'Mute' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show controls' }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Pause' }));
    idle();
    expect(screen.getByRole('button', { name: 'Pause' })).toBe(document.activeElement);
  });

  it('says that the stream is loading while a touched button keeps the hidden controls there', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: true, media: query, addEventListener: () => {}, removeEventListener: () => {},
    }));
    state.media.current = Object.defineProperty(document.createElement('video'), 'paused', { value: false });
    render(stage());
    screen.getByRole('button', { name: 'Pause' }).focus();
    idle();
    act(() => { fireEvent(state.media.current!, new Event('waiting')); });
    act(() => vi.advanceTimersByTime(2000));
    expect(screen.queryByText('Loading stream…')).not.toBeNull();
  });

  it('lets Space press the button Tab went to, and pause after a click', () => {
    render(stage());
    const mute = screen.getByRole('button', { name: 'Mute' });
    mute.focus();
    fireEvent.keyDown(mute, { key: 'Tab' });
    expect(fireEvent.keyDown(mute, { key: ' ' })).toBe(true);
    expect(spies.togglePause).not.toHaveBeenCalled();
    fireEvent.pointerDown(mute);
    expect(fireEvent.keyDown(mute, { key: ' ' })).toBe(false);
    expect(spies.togglePause).toHaveBeenCalledTimes(1);
  });
});
