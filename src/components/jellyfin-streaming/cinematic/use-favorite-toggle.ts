'use client';

import { useCallback, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { isOfflineError, OFFLINE_MESSAGE } from '@/lib/network-error';

/**
 * My List, optimistically.
 *
 * Each caller only ever knows its own item, so this keeps local state and
 * reconciles on failure rather than reaching for the query cache — a rail can
 * hold the same title twice (Continue watching and Next up share episodes) and
 * the two copies are allowed to disagree until the next fetch.
 */
export function useFavoriteToggle(itemId: string, initial: boolean) {
  const [isFavorite, setIsFavorite] = useState(initial);
  // A read of the title that says otherwise wins, as another device may have changed it.
  const [known, setKnown] = useState(initial);
  if (known !== initial) {
    setKnown(initial);
    setIsFavorite(initial);
  }
  const inFlight = useRef(false);
  const queryClient = useQueryClient();

  const toggle = useCallback(() => {
    if (inFlight.current) return;
    const next = !isFavorite;
    inFlight.current = true;
    setIsFavorite(next);
    const undo = (message: string) => {
      setIsFavorite(!next);
      toast.error(message);
    };
    void fetch('/api/jellyfin/catalog/favorite', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ itemId, favorite: next }),
    })
      .then((response) => {
        if (!response.ok) { undo('Could not change your list'); return; }
        // The title's own detail payload carries UserData.IsFavorite, and both
        // the overlay and the detail page seed their control from it. Left
        // alone the cache keeps the pre-toggle value, so re-opening a title
        // just added to My List offered to add it again. Only this item's
        // query is dropped — the rails carry the flag too, but they hold their
        // own optimistic copy and refetching every row on a toggle would cost
        // far more than it fixes. They only become stale, so Favorites is read
        // again when it is next opened.
        void queryClient.invalidateQueries({ queryKey: ['jellyfin', 'catalog'], refetchType: 'none' });
        void queryClient.invalidateQueries({ queryKey: ['jellyfin', 'catalog', 'item', itemId] });
      })
      .catch((error) => undo(isOfflineError(error) ? OFFLINE_MESSAGE : 'Could not change your list'))
      .finally(() => { inFlight.current = false; });
  }, [itemId, isFavorite, queryClient]);

  return { isFavorite, toggle };
}
