'use client';

import { useEffect } from 'react';

export const ANNOUNCE_EVENT = 'helprr:announce';

/**
 * Tells a screen reader how many results a search found, which others see at a
 * glance. Pass null while there is no search, or it is still running.
 */
export function useAnnounceResults(count: number | null) {
  useEffect(() => {
    if (count === null) return;
    const text = count === 0 ? 'No results' : `${count} result${count === 1 ? '' : 's'}`;
    // Not at every letter typed: that would talk over the letters.
    const timer = window.setTimeout(() => {
      window.dispatchEvent(new CustomEvent(ANNOUNCE_EVENT, { detail: text }));
    }, 700);
    return () => window.clearTimeout(timer);
  }, [count]);
}
