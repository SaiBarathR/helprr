'use client';

import { useCan } from '@/components/permission-provider';
import { Skeleton } from '@/components/ui/skeleton';
import { ListSkeleton } from '@/components/ui/list-skeleton';

// Route-level fallback matching the page's tab bar + session/library rows.
// Without the statistics permission the page has no tab bar.
export default function JellyfinLoading() {
  const canStats = useCan('jellyfin.stats');
  return (
    <div className="space-y-3">
      {canStats && <Skeleton className="h-9 w-64 rounded-lg" />}
      <ListSkeleton />
    </div>
  );
}
