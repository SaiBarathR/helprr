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

describe('the second try as a transcode, when the picture breaks', () => {
  it('is still there while the one for the title before is unanswered', async () => {
    h = await mountPlayback();
    await h.act(() => h.playback().playItem(MOVIE('one')));
    h.holdStreamInfo();
    await h.act(() => { h.element().dispatchEvent(new Event('error')); });
    // A second hold leaves the first one's request waiting for good.
    h.holdStreamInfo();
    h.releaseStreamInfo();
    h.failStreamInfoFor('two');
    await h.act(() => h.playback().playItem(MOVIE('two')));
    expect(h.requests.filter((request) => request.itemId === 'two')).toHaveLength(2);
  });
});

describe('repeating one title', () => {
  it('counts one play once when the repeat then fails to start', async () => {
    h = await mountPlayback();
    await h.act(() => h.playback().playItem(MOVIE('loop')));
    await h.act(() => h.playback().setRepeat('RepeatOne'));
    h.failStreamInfoFor('loop');
    await h.act(() => { h.element().dispatchEvent(new Event('ended')); });
    expect(h.playback().status).toBe('error');
    await h.act(() => h.playback().stop());
    expect(h.reports.filter((report) => report.event === 'stopped')).toHaveLength(1);
    expect(h.encodingStops).toContain('session-1');
  });

  it('tells Jellyfin each time it has been played to the end', async () => {
    h = await mountPlayback();
    await h.act(() => h.playback().playItem(MOVIE('loop')));
    await h.act(() => h.playback().setRepeat('RepeatOne'));
    await h.act(() => {
      h.element().currentTime = 1500;
      h.element().dispatchEvent(new Event('timeupdate'));
    });
    await h.act(() => { h.element().dispatchEvent(new Event('ended')); });

    expect(h.reports.filter((report) => report.event !== 'progress')).toMatchObject([
      { event: 'playing', playSessionId: 'session-1' },
      { event: 'stopped', playSessionId: 'session-1', positionTicks: 1500 * 10_000_000 },
      { event: 'playing', playSessionId: 'session-2' },
    ]);
  });
});
