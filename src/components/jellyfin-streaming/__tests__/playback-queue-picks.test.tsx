// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { mountPlayback, ITEM, type Harness } from './playback-restart-harness';

let h: Harness;
afterEach(() => h.cleanup());

const MOVIE = (id: string, extra: Partial<typeof ITEM> = {}) => ({ ...ITEM, Id: id, Type: 'Movie', ...extra }) as typeof ITEM;

describe('the speed picked in the player', () => {
  it('is still the speed after the next title loads', async () => {
    h = await mountPlayback();
    await h.act(() => h.playback().playItems([MOVIE('one'), MOVIE('two')], 0));
    await h.act(() => h.playback().setPlaybackRate(1.5));
    // A browser puts `playbackRate` back to the default when a new source loads.
    const el = h.element();
    el.load = () => { el.playbackRate = el.defaultPlaybackRate; };
    await h.act(() => h.playback().next());
    el.load();
    expect(el.playbackRate).toBe(1.5);
    expect(h.playback().playbackRate).toBe(1.5);
  });
});

describe('Play after a shuffled album', () => {
  it('starts the title that was picked and plays its list in order', async () => {
    h = await mountPlayback();
    const list = Array.from({ length: 12 }, (_, index) => MOVIE(`m${index}`));
    await h.act(() => h.playback().playItems(list, 0, { shuffle: true }));
    expect(h.playback().shuffled).toBe(true);
    await h.act(() => h.playback().stop());

    await h.act(() => h.playback().playItems(list, 4));

    expect(h.playback().stream?.item.Id).toBe('m4');
    expect(h.playback().queue.map((item) => item.Id)).toEqual(list.map((item) => item.Id));
    expect(h.playback().shuffled).toBe(false);
  });
});
