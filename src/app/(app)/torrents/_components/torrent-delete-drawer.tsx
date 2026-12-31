'use client';

import { useMemo, type Dispatch, type SetStateAction } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Drawer, DrawerContent, DrawerHeader, DrawerTitle, DrawerDescription, DrawerFooter, DrawerClose } from '@/components/ui/drawer';
import { SharedFilesWarning, useSharedFiles } from '@/components/torrents/shared-files-warning';
import { HiddenSelectionNote } from '@/components/media/bulk-action-bar';
import { Loader2 } from 'lucide-react';

export interface DeleteDrawerState {
  open: boolean;
  hash: string;
  name: string;
  deleteFiles: boolean;
  /** How many of the torrents the search or a filter hides from the list. */
  hidden?: number;
}

/** Confirms deleting one torrent or the selected ones, with the files only when asked. */
export function TorrentDeleteDrawer({
  deleteDrawer,
  setDeleteDrawer,
  handleDelete,
  deleting,
  instanceId,
}: {
  deleteDrawer: DeleteDrawerState;
  setDeleteDrawer: Dispatch<SetStateAction<DeleteDrawerState>>;
  handleDelete: () => void;
  deleting: boolean;
  instanceId: string | undefined;
}) {
  // One hash, or several joined with '|'.
  const hashes = useMemo(() => deleteDrawer.hash.split('|').filter(Boolean), [deleteDrawer.hash]);
  const shared = useSharedFiles(hashes, instanceId, deleteDrawer.open && deleteDrawer.deleteFiles && !deleting);
  return (
    <Drawer open={deleteDrawer.open} onOpenChange={(open) => !open && setDeleteDrawer({ ...deleteDrawer, open: false })}>
      <DrawerContent size="content">
        <DrawerHeader>
          <DrawerTitle>Delete Torrent</DrawerTitle>
          <DrawerDescription>
            Are you sure you want to delete &ldquo;{deleteDrawer.name}&rdquo;?
            <HiddenSelectionNote hidden={deleteDrawer.hidden ?? 0} count={hashes.length} />
          </DrawerDescription>
        </DrawerHeader>

        <div className="px-4 space-y-3">
          <label className="flex min-h-11 items-center gap-2 cursor-pointer">
            <Checkbox
              checked={deleteDrawer.deleteFiles}
              onCheckedChange={(checked) => setDeleteDrawer({ ...deleteDrawer, deleteFiles: checked === true })}
            />
            <span className="text-sm">Also delete downloaded files</span>
          </label>
          {deleteDrawer.deleteFiles && (
            <p className="text-xs text-destructive">
              Warning: This will permanently delete the downloaded files from disk.
            </p>
          )}
          {deleteDrawer.deleteFiles && <SharedFilesWarning shared={shared} />}
        </div>

        <DrawerFooter>
          <Button variant="destructive" onClick={handleDelete} disabled={deleting || shared.checking} className="w-full">
            {deleting ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Deleting...
              </>
            ) : (
              'Delete'
            )}
          </Button>
          <DrawerClose asChild>
            <Button variant="outline" className="w-full">Cancel</Button>
          </DrawerClose>
        </DrawerFooter>
      </DrawerContent>
    </Drawer>
  );
}
