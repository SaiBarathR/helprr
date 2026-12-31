// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createScrollTracker, READ_AFTER_MS } from './scroll-tracker';

let report: (entries: Array<{ target: Element; isIntersecting: boolean; intersectionRatio: number }>) => void;
let margin: string;
const passed = vi.fn();
let tracker: ReturnType<typeof createScrollTracker>;
let stop: () => void;

function card(id: string) {
  const element = document.createElement('div');
  document.body.append(element);
  let bottom = 400;
  element.getBoundingClientRect = () => ({ bottom, height: 200 }) as DOMRect;
  const unwatch = tracker.watch(id, element);
  return {
    unwatch,
    show: (ratio = 1) => report([{ target: element, isIntersecting: ratio > 0, intersectionRatio: ratio }]),
    /** Moves it without an event, as when a list drops the row in the same frame. */
    move: (to: number) => { bottom = to; },
    leave(to: number) {
      bottom = to;
      report([{ target: element, isIntersecting: false, intersectionRatio: 0 }]);
      window.dispatchEvent(new Event('scroll'));
      vi.advanceTimersByTime(20);
    },
  };
}
const gesture = () => window.dispatchEvent(new Event('wheel'));

beforeEach(() => {
  vi.useFakeTimers();
  passed.mockClear();
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: typeof report, options: { rootMargin: string }) { report = callback; margin = options.rootMargin; }
    observe() {}
    unobserve() {}
  });
  tracker = createScrollTracker(passed);
  stop = tracker.start();
});
afterEach(() => {
  stop();
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('scrolling past a video', () => {
  it('counts once it was on screen for a second and left through the top', () => {
    const video = card('a');
    video.show();
    vi.advanceTimersByTime(READ_AFTER_MS);
    gesture();
    expect(passed).not.toHaveBeenCalled();
    video.leave(-10);
    expect(passed.mock.calls).toEqual([['a']]);
    video.leave(-300);
    expect(passed).toHaveBeenCalledOnce();
  });

  it('does not count a video that flew by, or that only showed an edge', () => {
    const quick = card('quick');
    const edge = card('edge');
    gesture();
    quick.show();
    edge.show(0.3);
    vi.advanceTimersByTime(READ_AFTER_MS - 100);
    quick.leave(-10);
    vi.advanceTimersByTime(READ_AFTER_MS);
    edge.leave(-10);
    expect(passed).not.toHaveBeenCalled();
  });

  it('does not count one that left through the bottom, until it later leaves through the top', () => {
    const video = card('a');
    gesture();
    video.show();
    vi.advanceTimersByTime(READ_AFTER_MS);
    video.leave(1200);
    expect(passed).not.toHaveBeenCalled();
    video.leave(-10);
    expect(passed).toHaveBeenCalledOnce();
  });

  it('does not take a video behind the tab bar for one on screen', () => {
    const bar = document.createElement('nav');
    bar.dataset.appBottomNav = '';
    let place = { top: window.innerHeight - 80, height: 80 };
    bar.getBoundingClientRect = () => place as DOMRect;
    document.body.append(bar);
    card('a');
    expect(margin).toBe('-0px 0px -80px 0px');
    place = { top: 0, height: 80 };
    tracker = createScrollTracker(passed);
    card('a');
    expect(margin).toBe('-0px 0px -0px 0px');
  });

  it('ignores the page putting its scroll position back', () => {
    const video = card('a');
    video.show();
    vi.advanceTimersByTime(READ_AFTER_MS * 3);
    video.leave(-4000);
    video.unwatch();
    expect(passed).not.toHaveBeenCalled();
    // What is read after that jump counts as usual.
    const next = card('b');
    next.show();
    vi.advanceTimersByTime(READ_AFTER_MS);
    gesture();
    next.leave(-10);
    expect(passed.mock.calls).toEqual([['b']]);
  });

  it('counts nothing while paused, and starts over afterwards', () => {
    const before = card('before');
    gesture();
    before.show();
    vi.advanceTimersByTime(READ_AFTER_MS);
    tracker.setPaused(true);
    before.leave(-10);
    tracker.setPaused(false);
    before.leave(-20);
    expect(passed).not.toHaveBeenCalled();

    const after = card('after');
    tracker.setPaused(true);
    after.show();
    tracker.setPaused(false);
    vi.advanceTimersByTime(READ_AFTER_MS);
    after.leave(-10);
    expect(passed.mock.calls).toEqual([['after']]);
  });

  it('counts a video swiped aside in its row when the row leaves, and not one that never came on screen', () => {
    const swiped = card('swiped');
    const offscreen = card('offscreen');
    gesture();
    swiped.show();
    vi.advanceTimersByTime(READ_AFTER_MS);
    swiped.show(0);
    swiped.leave(-10);
    offscreen.leave(-10);
    expect(passed.mock.calls).toEqual([['swiped']]);
  });

  it('counts a video whose row is removed in the same frame it left', () => {
    const video = card('a');
    gesture();
    video.show();
    vi.advanceTimersByTime(READ_AFTER_MS);
    video.move(-900);
    video.unwatch();
    expect(passed.mock.calls).toEqual([['a']]);
  });

  it('does not count a video removed while it is still on screen', () => {
    const video = card('a');
    gesture();
    video.show();
    vi.advanceTimersByTime(READ_AFTER_MS);
    video.unwatch();
    expect(passed).not.toHaveBeenCalled();
  });
});
