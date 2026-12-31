'use client';

import { useEffect, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import { ANNOUNCE_EVENT } from '@/lib/announce';

/** The page's own heading, once it has one: not the loading view's, nor one still waiting for its title. */
function pageHeading(): string {
  const headings = document.querySelectorAll('#main h1');
  for (const heading of headings) {
    const text = heading.textContent?.trim();
    if (text && !heading.closest('[data-navigation-loading]')) return text;
  }
  return '';
}

/**
 * Says the new page's heading after a move between pages. Next's own announcer
 * speaks only when the document title changes, and here it is always "Helprr",
 * so a screen reader heard nothing when a page changed. Says search results too
 * (`useAnnounceResults`).
 */
export function PageAnnouncer() {
  const pathname = usePathname();
  const announced = useRef(pathname);
  const [message, setMessage] = useState('');

  useEffect(() => {
    // The first page is read out by the screen reader itself.
    if (announced.current === pathname) return;
    const main = document.getElementById('main');
    if (!main) return;
    announced.current = pathname;
    let said = '';
    const announce = () => {
      const heading = pageHeading();
      // Once each: the page goes on changing, and search results may have been said since.
      if (!heading || heading === said) return;
      said = heading;
      setMessage(heading);
    };
    announce();
    // A page that shows a spinner or a general heading first ("Movie") gets its
    // own one once its title has loaded.
    const observer = new MutationObserver(announce);
    observer.observe(main, { childList: true, characterData: true, subtree: true });
    const timer = window.setTimeout(() => observer.disconnect(), 10_000);
    return () => { observer.disconnect(); window.clearTimeout(timer); };
  }, [pathname]);

  useEffect(() => {
    const announce = (event: Event) => {
      const text = (event as CustomEvent<string>).detail;
      // The same count for another search has to differ to be spoken again.
      setMessage((last) => (last === text ? `${text}\u00a0` : text));
    };
    window.addEventListener(ANNOUNCE_EVENT, announce);
    return () => window.removeEventListener(ANNOUNCE_EVENT, announce);
  }, []);

  // aria-live as well: an open dialog hides the rest of the page, but not live regions.
  return <p role="status" aria-live="polite" className="sr-only">{message}</p>;
}
