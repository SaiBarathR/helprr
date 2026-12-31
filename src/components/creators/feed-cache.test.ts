import { InfiniteQueryObserver, QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchFeedPage, markedByHand, markScrolled, uniqueRows, releaseFeed } from './feed-cache';
import type { CreatorVideoPage } from './types';

const KEY = ['youtube', 'feed', 'segment=new'];
const signal = new AbortController().signal;
const fetchMock = vi.fn();
let client: QueryClient;
const read = (page: number) => fetchFeedPage<CreatorVideoPage>(client, KEY, '/api/youtube/feed?segment=new', page, signal);
const asked = () => Object.fromEntries(new URL(fetchMock.mock.lastCall![0], 'http://localhost').searchParams);

beforeEach(() => {
  client = new QueryClient();
  let minute = 0;
  fetchMock.mockReset().mockImplementation(async () => (
    { ok: true, json: async () => ({ videos: [{ id: 'a', isNew: true, unread: true }], asOf: `2026-10-01T00:0${minute++}:00.000Z` }) }
  ));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe('the list held as it was loaded', () => {
  it('reads every page after the first, and the first again, as of the first time', async () => {
    const first = await read(1);
    expect(asked()).toEqual({ segment: 'new', page: '1' });
    client.setQueryData(KEY, { pages: [first], pageParams: [1] });
    await read(2);
    expect(asked()).toEqual({ segment: 'new', page: '2', asOf: '2026-10-01T00:00:00.000Z' });
    client.setQueryData(KEY, { pages: [await read(1)], pageParams: [1] });
    await read(2);
    expect(asked().asOf).toBe('2026-10-01T00:00:00.000Z');
  });

  it('leaves out what was marked by hand, until the list is let go', async () => {
    client.setQueryData(KEY, { pages: [await read(1)], pageParams: [1] });
    markedByHand(client, 'youtube', ['a'], true);
    client.setQueryData(KEY, { pages: [await read(1)], pageParams: [1] });
    markedByHand(client, 'youtube', ['b'], true);
    await read(1);
    expect(asked().without).toBe('a,b');
    releaseFeed(client, 'youtube');
    await read(1);
    expect(asked()).toEqual({ segment: 'new', page: '1' });
  });

  it('lists a video again that was marked unseen after all', async () => {
    client.setQueryData(KEY, { pages: [await read(1)], pageParams: [1] });
    markedByHand(client, 'youtube', ['a', 'b'], true);
    markedByHand(client, 'youtube', ['a'], false);
    await read(1);
    expect(asked().without).toBe('b');
    markedByHand(client, 'youtube', ['b'], false);
    await read(1);
    expect(asked()).toEqual({ segment: 'new', page: '1', asOf: '2026-10-01T00:00:00.000Z' });
  });

  it('starts the list over when more was marked than an address can name', async () => {
    client.setQueryData(KEY, { pages: [await read(1)], pageParams: [1] });
    markedByHand(client, 'youtube', Array.from({ length: 101 }, (_, index) => `v${index}`), true);
    await read(1);
    expect(asked()).toEqual({ segment: 'new', page: '1' });
  });

  it('keeps what was scrolled past while the next page was loading', async () => {
    const video = (id: string) => ({ id, seen: false, isNew: true, unread: true });
    let answer: (page: unknown) => void = () => {};
    const observer = new InfiniteQueryObserver(client, {
      queryKey: KEY,
      queryFn: ({ pageParam }) => (pageParam === 1 ? { videos: [video('a')] } : new Promise((resolve) => { answer = resolve; })),
      initialPageParam: 1,
      getNextPageParam: (_last, pages) => pages.length + 1,
    });
    const stop = observer.subscribe(() => {});
    await vi.waitFor(() => expect(client.getQueryData(KEY)).toBeDefined());
    const loading = observer.fetchNextPage();
    markScrolled(client, 'youtube', ['a']);
    answer({ videos: [video('b')] });
    await loading;
    await vi.waitFor(() => expect(client.getQueryData(KEY)).toMatchObject({ pages: [{ videos: [{ id: 'a', seen: true, isNew: false }] }, { videos: [{ id: 'b', seen: false, isNew: true }] }] }));
    stop();
  });

  it('shows a row once when a new video pushed it onto the next page too', () => {
    const rows = ['new', 'a', 'b', 'b', 'c'].map((id) => ({ id }));
    expect(uniqueRows(rows, ({ id }) => id).map(({ id }) => id)).toEqual(['new', 'a', 'b', 'c']);
  });

  it('keeps the rows scrolled past, as seen, and takes them off "N new"', () => {
    const videos = [{ id: 'a', seen: false, isNew: true, unread: true }, { id: 'b', seen: false, isNew: false, unread: true }, { id: 'c', seen: false, isNew: true, unread: true }];
    client.setQueryData(KEY, { pages: [{ videos }], pageParams: [1] });
    client.setQueryData(['youtube', 'feed', 'groups', 'x'], { pages: [{ groups: [{ newCount: 5, videos }] }], pageParams: [1] });
    client.setQueryData(['youtube', 'video-states', 'a,c'], { a: { seen: false, watched: false }, c: { seen: false, watched: false } });
    // The shelf of expiring videos is one page, not a list of pages.
    client.setQueryData(['youtube', 'feed', 'expiring-shelf'], { videos });
    markScrolled(client, 'youtube', ['a', 'b']);
    const after = [{ id: 'a', seen: true, isNew: false, unread: false }, { id: 'b', seen: true, isNew: false, unread: false }, videos[2]];
    expect(client.getQueryData(KEY)).toMatchObject({ pages: [{ videos: after }] });
    expect(client.getQueryData(['youtube', 'feed', 'groups', 'x'])).toMatchObject({ pages: [{ groups: [{ newCount: 4, videos: after }] }] });
    expect(client.getQueryData(['youtube', 'video-states', 'a,c'])).toEqual({ a: { seen: true, watched: false }, c: { seen: false, watched: false } });
  });
});
