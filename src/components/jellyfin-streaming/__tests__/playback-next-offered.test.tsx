// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { NowPlayingBar } from '../now-playing-bar';
import { mountPlayback, ITEM, type Harness } from './playback-restart-harness';

let h: Harness;
afterEach(() => h.cleanup());

const MOVIE = (id: string) => ({ ...ITEM, Id: id, Type: 'Movie' }) as typeof ITEM;
const barNext = () => document.querySelector('root-mark[name="player-bar"] ~ * button[aria-label="Next"]') as HTMLButtonElement;

// Next past the last title stops playback, so on a lone film a press on the
// lock screen or a headphone's double tap closed the player.
describe('Next on the lock screen and the mini player', () => {
  it('is offered only while there is a title to go to', async () => {
    h = await mountPlayback({ children: <NowPlayingBar /> });
    await h.act(() => h.playback().playItems([MOVIE('one'), MOVIE('two')], 0));
    await h.act(() => h.playback().setVideoExpanded(false));
    expect(h.mediaSession.nexttrack).toBeTypeOf('function');
    expect(barNext().disabled).toBe(false);

    await h.act(() => h.mediaSession.nexttrack());
    await h.act(() => h.playback().setVideoExpanded(false));
    expect(h.playback().item?.Id).toBe('two');
    expect(h.mediaSession.nexttrack).toBeNull();
    expect(barNext().disabled).toBe(true);
  });

  it('is offered on a lone title that repeats', async () => {
    h = await mountPlayback({ children: <NowPlayingBar /> });
    await h.act(() => h.playback().playItem(MOVIE('one')));
    await h.act(() => h.playback().setVideoExpanded(false));
    expect(h.mediaSession.nexttrack).toBeNull();
    await h.act(() => h.playback().setRepeat('RepeatAll'));
    expect(h.mediaSession.nexttrack).toBeTypeOf('function');
    expect(barNext().disabled).toBe(false);
  });
});
