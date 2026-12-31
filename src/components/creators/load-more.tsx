'use client';

import type { FetchStatus } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { OFFLINE_MESSAGE } from '@/lib/network-error';
import { Button } from '@/components/ui/button';

interface PagedQuery {
  fetchStatus: FetchStatus;
  isFetchingNextPage: boolean;
  isFetchNextPageError: boolean;
  fetchNextPage: () => Promise<unknown>;
}

/** The button for a list's next page. A page that failed, or waits for a connection, says so here, and the videos already loaded stay. */
export function LoadMore({ query }: { query: PagedQuery }) {
  const offline = query.fetchStatus === 'paused';
  const failed = query.isFetchNextPageError && !query.isFetchingNextPage;
  return (
    <div className="space-y-1">
      {(offline || failed) && (
        <p role="alert" className="text-center text-sm text-muted-foreground">{offline ? OFFLINE_MESSAGE : "Couldn't load more videos."}</p>
      )}
      <Button variant="ghost" className="w-full" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
        {query.isFetchingNextPage && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
        {failed ? 'Try again' : 'Load more'}
      </Button>
    </div>
  );
}
