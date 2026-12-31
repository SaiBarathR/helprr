'use client';

import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { releaseFeed } from './feed-cache';
import { useCreatorPlatform } from './platform';

/** "Mark all as seen", for everything the user follows here or for one creator. Asks first: it cannot be undone. */
export function useMarkAllSeen(creator?: { id: string; displayName: string }) {
  const platform = useCreatorPlatform();
  const queryClient = useQueryClient();
  const [asking, setAsking] = useState(false);
  const mark = useMutation({
    mutationFn: async () => {
      const res = await fetch(`${platform.api}/feed/seen`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(creator ? { creatorId: creator.id } : {}),
      });
      if (!res.ok) throw new Error('Could not mark the videos as seen');
      return (await res.json()) as { marked: number };
    },
    onSuccess: ({ marked }) => {
      // No number: it covers muted and saved videos too, so it is more than the count that goes away.
      toast.success(marked === 0 ? 'Nothing left to mark' : 'All marked as seen');
      releaseFeed(queryClient, platform.id);
      void queryClient.invalidateQueries({ queryKey: [platform.id] });
    },
    onError: (error) => toast.error(error.message),
    onSettled: () => setAsking(false),
  });
  const everywhere = `the ${platform.creatorsLabel.toLowerCase()}${platform.id === 'youtube' ? ' and playlists' : ''} you follow`;
  return {
    ask: () => setAsking(true),
    dialog: (
      <ConfirmDialog
        open={asking}
        onOpenChange={(open) => { if (!open && !mark.isPending) setAsking(false); }}
        title={creator ? `Mark all of ${creator.displayName} as seen?` : 'Mark all as seen?'}
        description={`Every new video from ${creator ? creator.displayName : everywhere} is marked as seen, also ${creator ? '' : 'muted ones and '}those not shown on this page. Only for you, and nothing is deleted.`}
        confirmLabel="Mark all as seen"
        busy={mark.isPending}
        onConfirm={() => mark.mutate()}
      />
    ),
  };
}
