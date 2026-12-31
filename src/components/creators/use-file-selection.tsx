'use client';

import { Eye, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { FloatingActionBar } from '@/components/ui/floating-action-bar';
import { useBulkSelection } from '@/lib/use-bulk-selection';
import { ActionsMenu } from './actions-menu';
import type { ArchiveFile } from './file-types';
import type { FileActions } from './use-file-actions';
import { fileTarget } from './use-mark-videos';
import type { VideoSelection } from './video-card';

export const BAR_ICON_BUTTON = 'flex h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 rounded-lg px-2 text-sm font-medium hover:bg-accent active:bg-accent/80';

/** Selecting saved videos in the Library. Acts only on rows that are loaded, and says so when there are more. */
export function useFileSelection(files: ArchiveFile[], total: number, actions: FileActions) {
  const selection = useBulkSelection();
  const selected = files.filter((file) => selection.selectedKeys.has(file.id));
  const deletable = selected.filter(actions.canDelete);
  const allSelected = files.length > 0 && selected.length === files.length;

  return {
    active: selection.selectionMode,
    toggleMode: () => (selection.selectionMode ? selection.exit() : selection.enter()),
    startWith: (file: ArchiveFile) => () => {
      selection.enter();
      selection.selectMany([file.id]);
    },
    selectionFor: (file: ArchiveFile): VideoSelection | undefined => (selection.selectionMode
      ? { selected: selection.selectedKeys.has(file.id), onToggle: () => selection.toggle(file.id) }
      : undefined),
    setMany: (ids: string[], on: boolean) => (on ? selection.selectMany(ids) : selection.deselectMany(ids)),
    bar: selection.selectionMode && (
      <FloatingActionBar className="gap-1">
        <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground">{selected.length} selected</span>
        <Button
          variant="ghost"
          size="sm"
          className="h-11 px-2"
          disabled={files.length === 0}
          onClick={() => (allSelected ? selection.clear() : selection.selectMany(files.map((file) => file.id)))}
        >
          {allSelected ? 'Clear' : `Select ${files.length < total ? `${files.length} loaded` : `all ${files.length}`}`}
        </Button>
        <ActionsMenu
          label={`Mark ${selected.length} selected`}
          groups={[{ id: 'mark', actions: actions.marks.bulkActionsFor(selected.map(fileTarget), selection.exit) }]}
          className={BAR_ICON_BUTTON}
          side="top"
          icon={<><Eye className="h-5 w-5" /><span className="hidden sm:inline">Mark</span></>}
        />
        {actions.canManage && selected.length > 0 && (
          <button
            type="button"
            aria-label={`Delete ${deletable.length} selected`}
            disabled={deletable.length === 0}
            onClick={() => actions.deleteMany(selected, selection.exit)}
            className={`${BAR_ICON_BUTTON} text-destructive disabled:opacity-50`}
          >
            <Trash2 className="h-5 w-5" /><span className="hidden sm:inline">Delete {deletable.length}</span>
          </button>
        )}
      </FloatingActionBar>
    ),
  };
}

export type FileSelection = ReturnType<typeof useFileSelection>;
