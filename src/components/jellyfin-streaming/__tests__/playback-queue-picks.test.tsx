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
