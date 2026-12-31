'use client';

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useBadgeActions } from '@/components/layout/badge-provider';
import { markScrolled } from './feed-cache';
import { useCreatorPlatform } from './platform';
import { createScrollTracker, type ScrollTracker } from './scroll-tracker';
import type { CreatorVideoItem } from './types';

/** Long enough that a steady scroll sends a few batches, not a request a video. */
const SEND_AFTER_MS = 1500;
/** What one request may mark. */
const MAX_PER_REQUEST = 100;

/** Marks the videos the user scrolls past as seen, in batches. Put each one in a <ScrolledVideo>. */
export function useSeenOnScroll(paused: boolean): ScrollTracker {
  const platform = useCreatorPlatform();
  const queryClient = useQueryClient();
  const { refreshBadges } = useBadgeActions();
  const latest = useRef({ platform, queryClient, refreshBadges });
  useEffect(() => { latest.current = { platform, queryClient, refreshBadges }; });

  const [{ tracker, send }] = useState(() => {
    const waiting = new Set<string>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const sendAll = async () => {
      clearTimeout(timer);
      timer = undefined;
      const ids = [...waiting].slice(0, MAX_PER_REQUEST);
      if (ids.length === 0) return;
      for (const id of ids) waiting.delete(id);
      if (waiting.size > 0) void sendAll();
      const { platform: { id: platformId, api }, queryClient: client, refreshBadges: refresh } = latest.current;
      try {
        const res = await fetch(`${api}/videos/state`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ value: true, seen: ids, scrolled: true }),
          // The last batch goes out as the page is left.
          keepalive: true,
        });
        if (!res.ok) throw new Error('Not saved');
        const { results } = await res.json() as { results: Array<{ id: string; seen: boolean }> };
        const saved = results.filter((result) => result.seen).map((result) => result.id);
        // They are saved together, so one left out alone is a video that is gone.
        if (saved.length === 0) throw new Error('Not saved');
        markScrolled(client, platformId, saved);
        refresh();
      } catch {
        // Nothing the user did by hand, so nothing to tell them. It goes again with the next batch.
        for (const id of ids) waiting.add(id);
      }
    };
    return {
      send: sendAll,
      tracker: createScrollTracker((id) => {
        waiting.add(id);
        timer ??= setTimeout(() => void sendAll(), SEND_AFTER_MS);
      }),
    };
  });

  useEffect(() => tracker.setPaused(paused), [tracker, paused]);
  useEffect(() => {
    const stop = tracker.start();
    const onHide = () => { if (document.visibilityState === 'hidden') void send(); };
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', send);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', send);
      void send();
    };
  }, [tracker, send]);
  return tracker;
}

export function ScrolledVideo({ video, tracker, className, children }: {
  video: CreatorVideoItem;
  tracker: ScrollTracker;
  className?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const { id, unread } = video;
  // A layout effect: its cleanup still finds the card where it was when the list drops it.
  useLayoutEffect(() => (unread && ref.current ? tracker.watch(id, ref.current) : undefined), [tracker, id, unread]);
  return <div ref={ref} className={className}>{children}</div>;
}
