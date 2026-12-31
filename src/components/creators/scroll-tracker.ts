import { isScrollIntent } from '@/lib/route-scroll-state';

/** How long a video has to be on screen before scrolling past it counts. */
export const READ_AFTER_MS = 1000;
/** How much of it has to show: enough to see what it is, whatever the screen. */
const VISIBLE_PART = 0.6;
const INTENTS = ['wheel', 'touchmove', 'keydown', 'pointerdown'];

interface Card {
  element: HTMLElement;
  visible: boolean;
  /** On screen for READ_AFTER_MS. It stays read while a sideways row moves it off. */
  read: boolean;
  timer?: ReturnType<typeof setTimeout>;
}

/** Where the page's own content starts: cards slide under the sticky toolbar. */
function toolbarBottom(): number {
  const toolbar = document.querySelector<HTMLElement>('.page-toolbar');
  return toolbar ? toolbar.offsetHeight + (Number.parseFloat(getComputedStyle(toolbar).top) || 0) : 0;
}

/** How much of the bottom the phone's tab bar covers. It can also sit at the top, or be off (desktop). */
function tabBarHeight(): number {
  const bar = document.querySelector('[data-app-bottom-nav]')?.getBoundingClientRect();
  return bar && bar.height > 0 && bar.top > window.innerHeight / 2 ? Math.max(0, window.innerHeight - bar.top) : 0;
}

/**
 * Tells when a video was looked at and then scrolled away through the top of the screen.
 *
 * Only what the user scrolls counts. Until their first scroll gesture the page may still be
 * putting an earlier scroll position back, which jumps past videos nobody saw; that work
 * stops at the same gesture (RouteScrollRestoration), so every jump before it is ignored.
 */
export function createScrollTracker(onPassed: (id: string) => void) {
  const cards = new Map<string, Card>();
  let observer: IntersectionObserver | null = null;
  let top = 0;
  let paused = false;
  let userScrolls = false;

  const startClock = (card: Card) => {
    clearTimeout(card.timer);
    if (!paused && card.visible && !card.read) card.timer = setTimeout(() => { card.read = true; }, READ_AFTER_MS);
  };
  const forget = () => {
    for (const card of cards.values()) {
      card.read = false;
      startClock(card);
    }
  };
  const checkPassed = (id: string, card: Card) => {
    if (!card.read || paused || !userScrolls) return;
    const { bottom, height } = card.element.getBoundingClientRect();
    if (height === 0 || bottom > top) return;
    card.read = false;
    onPassed(id);
  };

  const getObserver = () => {
    if (observer) return observer;
    top = toolbarBottom();
    observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const card = cards.get((entry.target as HTMLElement).dataset.videoId ?? '');
        if (!card || card.element !== entry.target) continue;
        card.visible = entry.isIntersecting && entry.intersectionRatio >= VISIBLE_PART;
        if (card.visible) startClock(card);
        else clearTimeout(card.timer);
      }
    }, { rootMargin: `-${Math.round(top)}px 0px -${Math.round(tabBarHeight())}px 0px`, threshold: [0, VISIBLE_PART] });
    return observer;
  };

  let frame = 0;
  const onScroll = () => {
    if (!userScrolls) return forget();
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      for (const [id, card] of cards) checkPassed(id, card);
    });
  };
  const onIntent = (event: Event) => {
    if (isScrollIntent(event)) userScrolls = true;
  };
  // Nobody is looking at a tab in the background.
  const onVisibility = () => {
    for (const card of cards.values()) {
      if (document.visibilityState === 'hidden') clearTimeout(card.timer);
      else startClock(card);
    }
  };

  return {
    start() {
      for (const event of INTENTS) window.addEventListener(event, onIntent, { capture: true, passive: true });
      window.addEventListener('scroll', onScroll, { passive: true });
      document.addEventListener('visibilitychange', onVisibility);
      return () => {
        for (const event of INTENTS) window.removeEventListener(event, onIntent, { capture: true });
        window.removeEventListener('scroll', onScroll);
        document.removeEventListener('visibilitychange', onVisibility);
        if (frame) cancelAnimationFrame(frame);
        frame = 0;
        userScrolls = false;
      };
    },
    /** While paused nothing is read or passed, and what was read before is forgotten. */
    setPaused(next: boolean) {
      if (paused === next) return;
      paused = next;
      forget();
    },
    /** Call from a layout effect: its cleanup has to run while the element can still be measured. */
    watch(id: string, element: HTMLElement) {
      const card: Card = { element, visible: false, read: false };
      cards.set(id, card);
      element.dataset.videoId = id;
      getObserver().observe(element);
      return () => {
        // A fast scroll can take a card out of the virtual list before the next frame.
        checkPassed(id, card);
        clearTimeout(card.timer);
        observer?.unobserve(element);
        if (cards.get(id) === card) cards.delete(id);
      };
    },
  };
}

export type ScrollTracker = ReturnType<typeof createScrollTracker>;
