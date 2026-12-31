import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dropFromNew, fetchFeedPage, markScrolled, releaseFeed } from './feed-cache';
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
    dropFromNew(client, 'youtube', ['a']);
    client.setQueryData(KEY, { pages: [await read(1)], pageParams: [1] });
    dropFromNew(client, 'youtube', ['b']);
    await read(1);
    expect(asked().without).toBe('a,b');
    releaseFeed(client, 'youtube');
    await read(1);
    expect(asked()).toEqual({ segment: 'new', page: '1' });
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
