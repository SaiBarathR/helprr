// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CreatorPlatformProvider } from './platform';
import type { CreatorVideoItem } from './types';

const mocks = vi.hoisted(() => ({ passed: (() => {}) as (id: string) => void, watch: vi.fn(() => () => {}), setPaused: vi.fn(), refreshBadges: vi.fn() }));
vi.mock('./scroll-tracker', () => ({
  createScrollTracker: (onPassed: (id: string) => void) => {
    mocks.passed = onPassed;
    return { start: () => () => {}, setPaused: mocks.setPaused, watch: mocks.watch };
  },
}));
vi.mock('@/components/layout/badge-provider', () => ({ useBadgeActions: () => ({ refreshBadges: mocks.refreshBadges }) }));

import { ScrolledVideo, useSeenOnScroll } from './use-seen-on-scroll';

const fetchMock = vi.fn();
const sent = () => fetchMock.mock.calls.map(([url, init]) => [url, JSON.parse(init.body)]);
const VIDEOS = [{ id: 'a', unread: true }, { id: 'b', unread: false }] as CreatorVideoItem[];

function Feed({ paused = false }: { paused?: boolean }) {
  const tracker = useSeenOnScroll(paused);
  return VIDEOS.map((video) => <ScrolledVideo key={video.id} video={video} tracker={tracker}>{video.id}</ScrolledVideo>);
}
const page = (paused?: boolean) => (
  <QueryClientProvider client={new QueryClient()}><CreatorPlatformProvider platform="twitch"><Feed paused={paused} /></CreatorPlatformProvider></QueryClientProvider>
);

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockReset().mockImplementation(async (_url, { body }) => (
    { ok: true, json: async () => ({ results: JSON.parse(body).seen.map((id: string) => ({ id, seen: true })) }) }
  ));
  mocks.watch.mockClear();
  mocks.refreshBadges.mockClear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('sends what was scrolled past together, then reads the badge again', async () => {
  render(page());
  mocks.passed('a');
  mocks.passed('c');
  expect(fetchMock).not.toHaveBeenCalled();
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(sent()).toEqual([['/api/twitch/videos/state', { value: true, seen: ['a', 'c'], scrolled: true }]]);
  expect(mocks.refreshBadges).toHaveBeenCalledOnce();
});

it('sends the rest as the page is left, in requests the server takes', async () => {
  const view = render(page());
  for (let index = 0; index < 130; index++) mocks.passed(`v${index}`);
  view.unmount();
  await vi.advanceTimersByTimeAsync(0);
  expect(sent().map(([, body]) => body.seen.length).sort()).toEqual([100, 30]);
  expect(fetchMock.mock.calls.every(([, init]) => init.keepalive)).toBe(true);
});

it.each([
  ['failed', { ok: false }],
  ['was answered but not saved', { ok: true, json: async () => ({ results: [{ id: 'a', seen: false }] }) }],
])('sends a batch that %s again with the next one', async (_name, answer) => {
  render(page());
  fetchMock.mockResolvedValueOnce(answer);
  mocks.passed('a');
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(mocks.refreshBadges).not.toHaveBeenCalled();
  mocks.passed('b');
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(new Set(sent()[1][1].seen)).toEqual(new Set(['a', 'b']));
});

it('watches only videos with something to record, and stops during a selection', () => {
  const view = render(page());
  expect(mocks.watch.mock.calls.map((call) => (call as unknown[])[0])).toEqual(['a']);
  view.rerender(page(true));
  expect(mocks.setPaused).toHaveBeenLastCalledWith(true);
});
