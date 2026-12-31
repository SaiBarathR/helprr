import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AxiosError, type AxiosResponse } from 'axios';
import type { JellyfinClient } from '@/lib/jellyfin-client';
import { setWatched } from '@/lib/jellyfin-set-watched';

const NOW = new Date('2026-12-31T12:00:00Z');
const OLD = '2026-02-05T00:00:00Z';
const getItem = vi.fn();
const queryItems = vi.fn();
const markPlayed = vi.fn();
const markUnplayed = vi.fn();
const client = { getItem, queryItems, markPlayed, markUnplayed } as unknown as JellyfinClient;

const WATCHED = { Id: 'watched', UserData: { Played: true, LastPlayedDate: OLD, PlaybackPositionTicks: 0 } };
const PART = { Id: 'part', UserData: { Played: false, LastPlayedDate: OLD, PlaybackPositionTicks: 3_000 } };
const NEW = { Id: 'new', UserData: { Played: false, PlaybackPositionTicks: 0 } };
const SERIES = { Id: 'series', IsFolder: true, UserData: { Played: false } };

const answer = (item: object | null, held: object[] = []) => {
  getItem.mockImplementation(async () => {
    if (!item) throw new AxiosError('Not Found', undefined, undefined, undefined, { status: 404 } as AxiosResponse);
    return item;
  });
  queryItems.mockResolvedValue({ Items: held });
};

afterEach(() => { vi.useRealTimers(); });

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ now: NOW });
});

describe('setWatched on one title', () => {
  it('dates an unfinished title today, not on the day it was left', async () => {
    answer(PART);
    expect(await setWatched(client, 'part', true)).toBe(true);
    expect(markPlayed).toHaveBeenCalledExactlyOnceWith('part', NOW);
  });

  it('looks the title up by itself, since a list leaves out other versions of a film', async () => {
    answer(NEW);
    expect(await setWatched(client, 'new', true)).toBe(true);
    expect(getItem).toHaveBeenCalledExactlyOnceWith('new', '');
    expect(queryItems).not.toHaveBeenCalled();
  });

  it('leaves a watched title alone, so its date stays', async () => {
    answer(WATCHED);
    await setWatched(client, 'watched', true);
    expect(markPlayed).not.toHaveBeenCalled();
  });

  it('dates a title that is watched without a date', async () => {
    answer({ Id: 'undated', UserData: { Played: true } });
    await setWatched(client, 'undated', true);
    expect(markPlayed).toHaveBeenCalledExactlyOnceWith('undated', NOW);
  });

  it('unmarks a watched title, and keeps the place in a part-watched one', async () => {
    answer(WATCHED);
    await setWatched(client, 'watched', false);
    expect(markUnplayed).toHaveBeenCalledExactlyOnceWith('watched');
    answer(PART);
    await setWatched(client, 'part', false);
    expect(markUnplayed).toHaveBeenCalledTimes(1);
  });

  it('says so when this account has no such title', async () => {
    answer(null);
    expect(await setWatched(client, 'gone', true)).toBe(false);
    expect(markPlayed).not.toHaveBeenCalled();
  });
});

describe('setWatched on a series or season', () => {
  it('dates the unfinished episodes today and leaves the rest to one undated call', async () => {
    answer(SERIES, [WATCHED, PART, NEW]);
    await setWatched(client, 'series', true);
    expect(markPlayed.mock.calls).toEqual([['part', NOW], ['series']]);
  });

  it('unmarks only the watched episodes while another is part-watched', async () => {
    answer(SERIES, [WATCHED, PART, NEW]);
    await setWatched(client, 'series', false);
    expect(markUnplayed.mock.calls).toEqual([['watched']]);
  });

  it('unmarks in one call when no episode is part-watched', async () => {
    answer(SERIES, [WATCHED, NEW]);
    await setWatched(client, 'series', false);
    expect(markUnplayed.mock.calls).toEqual([['series']]);
  });
});
