'use client';

import { useEffect, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';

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
 * so a screen reader heard nothing when a page changed.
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
    const announce = () => {
      const heading = pageHeading();
      if (heading) setMessage(heading);
    };
    announce();
    // A page that shows a spinner or a general heading first ("Movie") gets its
    // own one once its title has loaded.
    const observer = new MutationObserver(announce);
    observer.observe(main, { childList: true, characterData: true, subtree: true });
    const timer = window.setTimeout(() => observer.disconnect(), 10_000);
    return () => { observer.disconnect(); window.clearTimeout(timer); };
  }, [pathname]);

  return <p role="status" className="sr-only">{message}</p>;
}
