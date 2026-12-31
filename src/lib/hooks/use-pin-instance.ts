'use client';

import { useEffect, useRef } from 'react';
import { usePathname } from 'next/navigation';
import { useQueryClient, type QueryKey } from '@tanstack/react-query';
import { NAVIGATION_START_EVENT, type NavigationStartDetail } from '@/lib/route-scroll-state';

/**
 * A page opened without `?instance=` shows the default instance's item. Ids are only unique
 * within an instance, so once the item says which one it came from, the address names it too:
 * everything the page then reads, links to, saves or deletes stays on that instance, also
 * after another one becomes the default.
 *
 * `keyFor` is the item's query key for an instance; the item moves along, so it isn't
 * loaded twice.
 */
export function usePinInstance(instance: string | undefined, answered: string | undefined, keyFor: (instance?: string) => QueryKey) {
  const queryClient = useQueryClient();
  const pathname = usePathname();
  const pinned = useRef(false);
  useEffect(() => {
    if (instance) {
      // The page reads the pinned copy now. The other one would only go stale and come
      // back the next time this address is opened.
      if (pinned.current) queryClient.removeQueries({ queryKey: keyFor(), exact: true });
      pinned.current = false;
      return;
    }
    // Back can move the address before this page is gone.
    if (!answered || window.location.pathname !== pathname) return;
    const params = new URLSearchParams(window.location.search);
    if (params.has('instance')) return;
    params.set('instance', answered);
    const loaded = queryClient.getQueryState(keyFor());
    const known = queryClient.getQueryState(keyFor(answered));
    if (loaded?.data && loaded.dataUpdatedAt > (known?.dataUpdatedAt ?? 0)) {
      queryClient.setQueryData(keyFor(answered), loaded.data, { updatedAt: loaded.dataUpdatedAt });
    }
    pinned.current = true;
    const href = `${pathname}?${params}${window.location.hash}`;
    // The same view under a fuller address, so the scroll position stays as it is.
    const detail: NavigationStartDetail = { kind: 'replace', href, preserveScroll: true };
    window.dispatchEvent(new CustomEvent(NAVIGATION_START_EVENT, { detail }));
    // Next follows a replaceState only when the entry's own marker is not passed back.
    const { __NA: _next, ...state } = (window.history.state ?? {}) as Record<string, unknown>;
    void _next;
    window.history.replaceState(state, '', href);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyFor is a new function each render; it belongs to the item `answered` came with
  }, [instance, answered, pathname, queryClient]);
}
