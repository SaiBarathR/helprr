'use client';

import { useEffect } from 'react';

export const ANNOUNCE_EVENT = 'helprr:announce';

/**
 * Tells a screen reader how many results a search found, which others see at a
 * glance. Pass null while there is no search, or it is still running, and `more`
 * when the count is only what has loaded so far.
 */
export function useAnnounceResults(count: number | null, more = false) {
  const text = count === null ? null
    : more ? 'Results found, more load as you scroll'
      : count === 0 ? 'No results' : `${count} result${count === 1 ? '' : 's'}`;
  useEffect(() => {
    if (text === null) return;
    // Not at every letter typed: that would talk over the letters.
    const timer = window.setTimeout(() => {
      window.dispatchEvent(new CustomEvent(ANNOUNCE_EVENT, { detail: text }));
    }, 700);
    return () => window.clearTimeout(timer);
  }, [text]);
}
