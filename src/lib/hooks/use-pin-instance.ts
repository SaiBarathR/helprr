'use client';

import { useEffect, useRef } from 'react';
import { usePathname } from 'next/navigation';
import { useQueryClient, type QueryKey } from '@tanstack/react-query';
import { NAVIGATION_START_EVENT, type NavigationStartDetail } from '@/lib/route-scroll-state';

/** How long a slow request of the page may hold the address back. */
const PIN_WAIT_MS = 1000;

/** What the page read without naming an instance. A library list's 'default' means every instance. */
const isUnpinned = (key: QueryKey) => key.includes('default') && key[1] !== 'library';

/**
 * A page opened without `?instance=` shows the default instance's item. Ids are only unique
 * within an instance, so once the item says which one it came from, the address names it too:
 * everything the page then reads, links to, saves or deletes stays on that instance, also
 * after another one becomes the default.
 *
 * What the page has loaded moves along under the instance's own query keys, so nothing loads
 * twice and no spinner comes back. For that the address waits for the requests under way.
 */
export function usePinInstance(instance: string | undefined, answered: string | undefined) {
  const queryClient = useQueryClient();
  const pathname = usePathname();
  const moved = useRef<QueryKey[]>([]);
  useEffect(() => {
    if (instance) {
      // The page reads the pinned copies now. The others would only go stale and come
      // back the next time this address is opened.
      const keys = moved.current;
      moved.current = [];
      // After this commit: requests declared below this hook still hold the old key now.
      if (keys.length) setTimeout(() => keys.forEach((queryKey) => queryClient.removeQueries({ queryKey, exact: true, type: 'inactive' })), 0);
      return;
    }
    if (!answered) return;

    const cache = queryClient.getQueryCache();
    const pageQueries = () => cache.findAll({ type: 'active', predicate: (query) => isUnpinned(query.queryKey) });

    function pin() {
      stop();
      // Back can move the address before this page is gone.
      if (window.location.pathname !== pathname) return;
      const params = new URLSearchParams(window.location.search);
      if (params.has('instance')) return;
      params.set('instance', answered!);
      for (const { queryKey, state } of pageQueries()) {
        const pinnedKey = queryKey.map((part) => (part === 'default' ? answered : part));
        const known = queryClient.getQueryState(pinnedKey);
        if (state.data !== undefined && state.dataUpdatedAt > (known?.dataUpdatedAt ?? 0)) {
          queryClient.setQueryData(pinnedKey, state.data, { updatedAt: state.dataUpdatedAt });
        }
        moved.current.push(queryKey);
      }
      const href = `${pathname}?${params}${window.location.hash}`;
      // The same view under a fuller address, so the scroll position stays as it is.
      const detail: NavigationStartDetail = { kind: 'replace', href, preserveScroll: true };
      window.dispatchEvent(new CustomEvent(NAVIGATION_START_EVENT, { detail }));
      // Next follows a replaceState only when the entry's own marker is not passed back.
      const { __NA: _next, ...state } = (window.history.state ?? {}) as Record<string, unknown>;
      void _next;
      window.history.replaceState(state, '', href);
    }
    const pinWhenLoaded = () => {
      if (!pageQueries().some((query) => query.state.fetchStatus === 'fetching')) pin();
    };
    // After this commit: the item itself may have just enabled more requests.
    let unsubscribe = () => {};
    const start = setTimeout(() => {
      unsubscribe = cache.subscribe(pinWhenLoaded);
      pinWhenLoaded();
    }, 0);
    const limit = setTimeout(pin, PIN_WAIT_MS);
    function stop() {
      clearTimeout(start);
      clearTimeout(limit);
      unsubscribe();
    }
    return stop;
  }, [instance, answered, pathname, queryClient]);
}
