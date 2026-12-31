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

  it('is not the speed of music, which has no control to undo it', async () => {
    h = await mountPlayback({ audioIds: ['song'] });
    await h.act(() => h.playback().playItem(MOVIE('film')));
    await h.act(() => h.playback().setPlaybackRate(1.5));
    await h.act(() => h.playback().playItem(MOVIE('song', { Type: 'Audio', MediaType: 'Audio' })));
    expect([h.element().playbackRate, h.element().defaultPlaybackRate]).toEqual([1, 1]);
    await h.act(() => h.playback().playItem(MOVIE('film')));
    expect(h.element().playbackRate).toBe(1.5);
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

describe('picking a title in the queue', () => {
  const minutes = (count: number) => count * 60 * 10_000_000;

  it('goes back to where it was left in this queue', async () => {
    h = await mountPlayback();
    await h.act(() => h.playback().playItems([MOVIE('one'), MOVIE('two')], 0));
    h.element().currentTime = 300;
    await h.act(() => h.playback().playQueueIndex(1));
    expect(h.requests.at(-1)).toMatchObject({ itemId: 'two', startTimeTicks: 0 });
    h.element().currentTime = 5;

    await h.act(() => h.playback().playQueueIndex(0));

    expect(h.requests.at(-1)).toMatchObject({ itemId: 'one', startTimeTicks: minutes(5) });
  });

  it('starts a finished title from the beginning', async () => {
    h = await mountPlayback();
    await h.act(() => h.playback().playItems([MOVIE('one', { UserData: { PlaybackPositionTicks: minutes(20) } as never }), MOVIE('two')], 0));
    await h.act(() => {
      h.element().currentTime = 1495;
      h.element().dispatchEvent(new Event('timeupdate'));
    });
    await h.act(() => h.playback().next());

    await h.act(() => h.playback().playQueueIndex(0));

    expect(h.requests.at(-1)).toMatchObject({ itemId: 'one', startTimeTicks: 0 });
  });

  it('goes back to the place when another title was picked but never started', async () => {
    h = await mountPlayback();
    await h.act(() => h.playback().playItems([MOVIE('one'), MOVIE('two')], 0));
    h.element().currentTime = 300;
    h.holdStreamInfo();
    await h.act(() => { void h.playback().playQueueIndex(1); });
    await h.act(() => { void h.playback().playQueueIndex(0); });
    await h.act(() => h.releaseStreamInfo());
    expect(h.requests.at(-1)).toMatchObject({ itemId: 'one', startTimeTicks: minutes(5) });
  });

  it('goes back to the place when the other title failed', async () => {
    h = await mountPlayback();
    await h.act(() => h.playback().playItems([MOVIE('one'), MOVIE('two')], 0));
    h.element().currentTime = 300;
    h.failStreamInfoFor('two');
    await h.act(() => h.playback().playQueueIndex(1));
    expect(h.playback().status).toBe('error');
    await h.act(() => h.playback().playQueueIndex(0));
    expect(h.requests.at(-1)).toMatchObject({ itemId: 'one', startTimeTicks: minutes(5) });
  });

  it('leaves the title alone that is already playing', async () => {
    h = await mountPlayback();
    await h.act(() => h.playback().playItems([MOVIE('one'), MOVIE('two')], 0));
    h.element().currentTime = 300;

    await h.act(() => h.playback().playQueueIndex(0));

    expect(h.requests).toHaveLength(1);
    expect(h.element().currentTime).toBe(300);
  });
});

describe('a track picked before Play', () => {
  const film = MOVIE('film', { MediaSources: [{ Id: 'file-1' }] as never });

  it('is asked for with the file it belongs to, or Jellyfin ignores it', async () => {
    h = await mountPlayback();
    await h.act(() => h.playback().playItem(film, { audioStreamIndex: 2, subtitleStreamIndex: null }));
    expect(h.requests).toMatchObject([{ audioStreamIndex: 2, mediaSourceId: 'file-1' }]);
  });

  it('leaves the choice of file to Jellyfin when no track was picked', async () => {
    h = await mountPlayback();
    await h.act(() => h.playback().playItem(film, { audioStreamIndex: null, subtitleStreamIndex: null }));
    expect(h.requests[0].mediaSourceId).toBeUndefined();
  });
});
