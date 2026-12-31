// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { JellyfinItem } from '@/types/jellyfin';
import { mountPlayback, ITEM, type Harness } from './playback-restart-harness';

let h: Harness;
afterEach(() => h.cleanup());

const container = (Id: string, Type: string) => ({ Id, Type, IsFolder: true, Name: Id }) as JellyfinItem;
const episode = (season: number, number: number) => ({
  ...ITEM, Id: `s${season}e${number}`, SeriesId: 'show', SeasonId: `season-${season}`, ParentIndexNumber: season, IndexNumber: number,
}) as JellyfinItem;

/** Answers the catalog from `answer`, and leaves everything else to the harness. */
async function mountWith(answer: (url: URL) => JellyfinItem[] | undefined) {
  h = await mountPlayback();
  const rest = fetch;
  const asked: URL[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const items = url.pathname.startsWith('/api/jellyfin/catalog/') ? answer(url) : undefined;
    if (!items) return rest(input, init);
    asked.push(url);
    return new Response(JSON.stringify({ items }), { status: 200 });
  }));
  return asked;
}

describe('Play on a show longer than the queue holds', () => {
  const listed = Array.from({ length: 4 }, (_, index) => episode(1, index + 1));
  const catalog = (url: URL) => {
    if (url.pathname.endsWith('/next-up')) return [episode(9, 2)];
    if (url.searchParams.get('parentId') === 'season-9') return [episode(9, 1), episode(9, 2), episode(9, 3)];
    if (url.searchParams.get('parentId') === 'season-8') return [episode(8, 1), episode(8, 2)];
    return listed;
  };

  it('starts the episode its button names, not the first of the show', async () => {
    await mountWith(catalog);
    await h.act(() => h.playback().playItem(container('show', 'Series')));
    expect(h.playback().stream?.item.Id).toBe('s9e2');
    expect(h.playback().queue.map((item) => item.Id)).toEqual(['s9e1', 's9e2', 's9e3']);
  });

  it('starts a season past the end of the list inside that season', async () => {
    await mountWith(catalog);
    await h.act(() => h.playback().playItem({ ...container('season-8', 'Season'), SeriesId: 'show', IndexNumber: 8 }));
    expect(h.playback().stream?.item.Id).toBe('s8e1');
  });

  it('gives an episode past the end of the list its season as the queue', async () => {
    await mountWith(catalog);
    await h.act(() => h.playback().playItem(episode(9, 2)));
    expect(h.playback().index).toBe(1);
    expect(h.playback().queue.map((item) => item.Id)).toEqual(['s9e1', 's9e2', 's9e3']);
  });
});
