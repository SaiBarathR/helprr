// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mountPlayback, ITEM, type Harness } from './playback-restart-harness';

let h: Harness;
afterEach(() => { h.cleanup(); vi.restoreAllMocks(); });

const MOVIE = (id: string) => ({ ...ITEM, Id: id, Type: 'Movie' }) as typeof ITEM;

describe('the second try as a transcode', () => {
  it('is still there after another title was picked during an earlier one', async () => {
    h = await mountPlayback();
    await h.act(() => h.playback().playItem(MOVIE('playing')));
    // The first try of this one fails, and the viewer picks another title
    // while the failed stream is being released.
    h.failStreamInfoFor('broken');
    h.holdStopRequests();
    await h.act(() => { void h.playback().playItem(MOVIE('broken')); });
    await h.act(() => { void h.playback().playItem(MOVIE('other')); });
    await h.act(() => { h.releaseStopReport(); h.releaseEncodingStop(); });

    await h.act(() => h.playback().playItem(MOVIE('broken')));

    expect(h.requests.filter((request) => request.itemId === 'broken')).toHaveLength(3);
  });
});
