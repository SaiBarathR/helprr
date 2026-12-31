'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Eye, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { FloatingActionBar } from '@/components/ui/floating-action-bar';
import { useBulkSelection } from '@/lib/use-bulk-selection';
import { ActionsMenu } from './actions-menu';
import type { CreatorVideoItem } from './types';
import type { VideoSelection } from './video-card';
import { BAR_ICON_BUTTON } from './use-file-selection';
import type { VideoActions } from './use-video-actions';
import { useCreatorPlatform } from './platform';

/** Selecting videos on the feed and on a streamer: downloads what is missing, deletes what is saved, marks any of them. */
export function useVideoSelection(rows: CreatorVideoItem[], actions: VideoActions) {
  const platform = useCreatorPlatform();
  const queryClient = useQueryClient();
  const selection = useBulkSelection();

  const selected = rows.filter((video) => selection.selectedKeys.has(video.id));
  // Any video can be marked. The rest is checked here, as a selected video can start downloading before the bar is used.
  const toDelete = selected.filter(actions.isDeletable);
  const toDownload = selected.filter(actions.isDownloadable);

  const downloadSelected = useMutation({
    mutationFn: async () => {
      const results = await Promise.allSettled(toDownload.map(async ({ id: videoId }) => {
        const res = await fetch(`${platform.api}/jobs`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ videoId, clientRequestId: crypto.randomUUID() }),
        });
        if (!res.ok) throw new Error('refused');
      }));
      return results.filter((result) => result.status === 'rejected').length;
    },
    onSuccess: (failed) => {
      const queued = toDownload.length - failed;
      if (failed > 0) toast.error(`${queued} queued, ${failed} could not be queued`);
      else toast.success(`${queued} queued`);
      selection.exit();
      void queryClient.invalidateQueries({ queryKey: [platform.id] });
    },
  });

  return {
    active: selection.selectionMode,
    toggleMode: () => (selection.selectionMode ? selection.exit() : selection.enter()),
    /** The long-press action that starts selecting with this video. */
    startWith: (video: CreatorVideoItem) => () => {
      selection.enter();
      selection.selectMany([video.id]);
    },
    selectionFor: (video: CreatorVideoItem): VideoSelection | undefined => (
      selection.selectionMode
        ? { selected: selection.selectedKeys.has(video.id), onToggle: () => selection.toggle(video.id) }
        : undefined
    ),
    bar: selection.selectionMode && selected.length > 0 && (
      <FloatingActionBar>
        <span className="min-w-0 flex-1 text-sm text-muted-foreground">{selected.length} selected</span>
        <ActionsMenu
          label={`Mark ${selected.length} selected`}
          groups={[{ id: 'mark', actions: actions.marks.bulkActionsFor(selected.map(actions.markTarget), selection.exit) }]}
          className={BAR_ICON_BUTTON}
          side="top"
          icon={<><Eye className="h-5 w-5" /><span className="hidden sm:inline">Mark</span></>}
        />
        {toDelete.length > 0 && (
          <Button
            variant="ghost"
            size="sm"
            className="text-destructive"
            onClick={() => {
              actions.deleteFiles(toDelete);
              selection.exit();
            }}
          >
            Delete {toDelete.length}
          </Button>
        )}
        {toDownload.length > 0 && (
          <Button size="sm" disabled={downloadSelected.isPending} onClick={() => downloadSelected.mutate()}>
            {downloadSelected.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : `Download ${toDownload.length}`}
          </Button>
        )}
      </FloatingActionBar>
    ),
  };
}
