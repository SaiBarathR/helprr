'use client';

import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useBadgeActions } from '@/components/layout/badge-provider';

/**
 * Nearly everything done in this section can change how many videos are new: a bell, a follow,
 * a mark, a hide, a deleted file. So each action that worked reads the count again, at once.
 */
export function NewCountRefresher() {
  const queryClient = useQueryClient();
  const { refreshBadges } = useBadgeActions();
  useEffect(() => {
    let left = false;
    const stop = queryClient.getMutationCache().subscribe((event) => {
      if (event.type !== 'updated') return;
      if (event.action.type === 'success') refreshBadges();
      if (left && queryClient.isMutating() === 0) stop();
    });
    return () => {
      // An action still on its way when the user leaves this section counts too.
      left = true;
      if (queryClient.isMutating() === 0) stop();
    };
  }, [queryClient, refreshBadges]);
  return null;
}
