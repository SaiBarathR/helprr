'use client';

import { useEffect } from 'react';
import { useQueryClient, type QueryKey } from '@tanstack/react-query';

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
  useEffect(() => {
    if (instance || !answered) return;
    const params = new URLSearchParams(window.location.search);
    if (params.has('instance')) return;
    params.set('instance', answered);
    const loaded = queryClient.getQueryState(keyFor());
    if (loaded?.data) queryClient.setQueryData(keyFor(answered), loaded.data, { updatedAt: loaded.dataUpdatedAt });
    // Next follows a replaceState only when the entry's own marker is not passed back.
    const { __NA: _next, ...state } = (window.history.state ?? {}) as Record<string, unknown>;
    void _next;
    window.history.replaceState(state, '', `${window.location.pathname}?${params}${window.location.hash}`);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyFor is a new function each render; it belongs to the item `answered` came with
  }, [instance, answered, queryClient]);
}
