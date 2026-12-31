'use client';

import { useState } from 'react';
import { useMutation, useQueryClient, type InfiniteData, type QueryKey } from '@tanstack/react-query';
import { CheckCircle2, ExternalLink, HardDrive, Info, Moon, Pin, PinOff, Play, RotateCcw, Trash2, Zap } from 'lucide-react';
import { toast } from 'sonner';
import { useMe, hasCapability } from '@/components/permission-provider';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import type { ContextActionGroup } from '@/components/ui/quick-context-menu';
import type { SwipeAction } from '@/components/ui/swipe-row';
import { formatBytes } from '@/lib/format';
import { deleteFiles, deleteMessage, nothingDeleted } from './delete-files';
import type { ArchiveFile, FileGroupPage } from './file-types';
import { useCreatorPlatform } from './platform';
import { fileTarget, useMarkVideos } from './use-mark-videos';

type Confirming = { action: 'delete' | 'delete-original' | 'restore'; file: ArchiveFile };

interface FilePage {
  files: ArchiveFile[];
}

async function send(url: string, method: string, body?: unknown) {
  const res = await fetch(url, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error || 'Request failed');
}

export const CONFIRMATIONS = {
  delete: {
    title: 'Delete this video?',
    description: () => 'It is removed from the disk and from Jellyfin, with its subtitles, any chat and any kept original. This cannot be undone.',
    confirmLabel: 'Delete',
  },
  'delete-original': {
    title: 'Delete the original?',
    description: (file: ArchiveFile) => `Frees ${file.originalSizeBytes ? formatBytes(file.originalSizeBytes) : 'its space'}. The re-encoded video stays and still plays, but you can no longer restore the original.`,
    confirmLabel: 'Delete original',
  },
  restore: {
    title: 'Restore the original?',
    description: (file: ArchiveFile) => `The original goes back in place and the re-encoded copy is deleted, so this uses ${file.originalSizeBytes ? `${formatBytes(file.originalSizeBytes - file.sizeBytes)} more` : 'more'} space. Jellyfin keeps your watched state.`,
    confirmLabel: 'Restore',
  },
} as const;

/** What a bulk delete takes, and what it leaves. */
export function describeBulkDelete(files: ArchiveFile[], skipped: number) {
  const originals = files.reduce((sum, file) => sum + (file.originalKept ? file.originalSizeBytes ?? 0 : 0), 0);
  const kept = files.filter((file) => file.keepForever).length;
  return {
    size: `${formatBytes(files.reduce((sum, file) => sum + file.sizeBytes, 0))}${originals > 0 ? `, plus ${formatBytes(originals)} of kept originals` : ''}`,
    keepForever: kept === 0 ? null : `${kept === files.length ? (kept === 1 ? 'It is' : 'All are') : `${kept} of them ${kept === 1 ? 'is' : 'are'}`} set to Keep forever.`,
    skipped: skipped === 0 ? null : `${skipped} more ${skipped === 1 ? 'stays, as a job is on it.' : 'stay, as a job is on them.'}`,
  };
}

/** What can be done to a saved file. The routes check every one of these again. */
export function useFileActions() {
  const platform = useCreatorPlatform();
  const queryClient = useQueryClient();
  const canManage = hasCapability(useMe(), platform.canManage);
  const marks = useMarkVideos();
  const [confirming, setConfirming] = useState<Confirming | null>(null);
  const [deleting, setDeleting] = useState<{ files: ArchiveFile[]; skipped: number; onDone: () => void } | null>(null);
  const refresh = () => void queryClient.invalidateQueries({ queryKey: [platform.id] });
  const fail = (error: Error) => toast.error(error.message);

  const keepForever = useMutation({
    mutationFn: ({ file, keep }: { file: ArchiveFile; keep: boolean }) => send(`${platform.api}/files/${file.id}`, 'PATCH', { keepForever: keep }),
    // The switch answers the tap; a failure puts it back, as a video that only looks protected is not.
    onMutate: async ({ file, keep }) => {
      await Promise.all([
        queryClient.cancelQueries({ queryKey: [platform.id, 'files'] }),
        queryClient.cancelQueries({ queryKey: [platform.id, 'file', file.id] }),
      ]);
      const before: Array<[QueryKey, unknown]> = [
        ...queryClient.getQueriesData({ queryKey: [platform.id, 'files'] }),
        ...queryClient.getQueriesData({ queryKey: [platform.id, 'file', file.id] }),
      ];
      const mark = (item: ArchiveFile) => (item.id === file.id ? { ...item, keepForever: keep } : item);
      // Library pages are the plain list or the list by channel.
      queryClient.setQueriesData<InfiniteData<FilePage | FileGroupPage>>({ queryKey: [platform.id, 'files'] }, (data) => data && {
        ...data,
        pages: data.pages.map((page) => ('groups' in page
          ? { ...page, groups: page.groups.map((group) => ({ ...group, files: group.files.map(mark) })) }
          : { ...page, files: page.files.map(mark) })),
      });
      queryClient.setQueryData<ArchiveFile>([platform.id, 'file', file.id], (data) => data && { ...data, keepForever: keep });
      return before;
    },
    onSettled: refresh,
    onError: (error, _variables, before) => {
      for (const [key, data] of before ?? []) queryClient.setQueryData(key, data);
      fail(error);
    },
  });

  const reencode = useMutation({
    mutationFn: ({ file, when }: { file: ArchiveFile; when: 'now' | 'tonight' }) => send(`${platform.api}/files/${file.id}/reencode`, 'POST', { when }),
    onSuccess: (_data, { when }) => {
      toast.success(when === 'now' ? 'Re-encoding starts within a minute' : 'Queued for tonight');
      refresh();
    },
    onError: fail,
  });

  const confirm = useMutation({
    mutationFn: ({ action, file }: Confirming) => {
      if (action === 'delete') return send(`${platform.api}/files/${file.id}`, 'DELETE');
      if (action === 'restore') return send(`${platform.api}/files/${file.id}/original/restore`, 'POST');
      return send(`${platform.api}/files/${file.id}/original`, 'DELETE');
    },
    onSuccess: (_data, { action }) => {
      toast.success(action === 'restore' ? 'Restoring the original' : action === 'delete' ? 'Deleting the video' : 'Deleting the original');
      setConfirming(null);
      refresh();
    },
    onError: fail,
  });

  const deleteMany = useMutation({
    mutationFn: ({ files }: { files: ArchiveFile[]; onDone: () => void }) => deleteFiles(platform, files.map((file) => file.id)),
    onSuccess: (outcome, { onDone }) => {
      const { ok, text } = deleteMessage(outcome);
      if (ok) toast.success(text);
      else toast.error(text);
      setDeleting(null);
      // A selection that could not be deleted stays, to try again.
      if (!nothingDeleted(outcome)) onDone();
      refresh();
    },
  });

  const idle = (file: ArchiveFile) => canManage && !file.activeJob;
  // A re-encode still waiting for the night is cancelled by the delete, so it holds nothing up.
  const canDelete = (file: ArchiveFile) => idle(file) || (canManage && file.activeJob?.kind === 'REENCODE' && file.activeJob.state === 'QUEUED');
  const canReencode = (file: ArchiveFile) => canManage && !file.reencodedAt && file.videoCodec !== 'hevc'
    && (!file.activeJob || (file.activeJob.kind === 'REENCODE' && file.activeJob.state !== 'RUNNING'));

  const groupsFor = (file: ArchiveFile, onSelect?: () => void): ContextActionGroup[] => [
    {
      id: 'open',
      actions: [
        { id: 'open', label: 'File details', icon: <HardDrive className="h-4 w-4" />, href: `${platform.base}/library/${file.id}` },
        { id: 'video', label: 'View video', icon: <Info className="h-4 w-4" />, href: `${platform.videoPath}/${file.videoId}` },
        ...(file.jellyfinItemId
          ? [{ id: 'play', label: 'Play in Helprr', icon: <Play className="h-4 w-4" />, href: `/jellyfin/library/item/${file.jellyfinItemId}` }]
          : []),
        { id: 'twitch', label: `Open on ${platform.name}`, icon: <ExternalLink className="h-4 w-4" />, href: platform.externalVideoUrl(file.externalId), external: true },
      ],
    },
    {
      id: 'state',
      actions: [
        ...(onSelect ? [{ id: 'select', label: 'Select', icon: <CheckCircle2 className="h-4 w-4" />, onSelect }] : []),
        marks.actionFor(fileTarget(file)),
      ],
    },
    {
      id: 'reencode',
      actions: canReencode(file)
        ? [
            { id: 'now', label: 'Re-encode now', icon: <Zap className="h-4 w-4" />, onSelect: () => reencode.mutate({ file, when: 'now' }) },
            { id: 'tonight', label: 'Re-encode tonight', icon: <Moon className="h-4 w-4" />, onSelect: () => reencode.mutate({ file, when: 'tonight' }) },
          ]
        : [],
    },
    {
      id: 'keep',
      actions: canManage
        ? [{
            id: 'keep',
            label: file.keepForever ? 'Stop keeping forever' : 'Keep forever',
            icon: file.keepForever ? <PinOff className="h-4 w-4" /> : <Pin className="h-4 w-4" />,
            onSelect: () => keepForever.mutate({ file, keep: !file.keepForever }),
          }]
        : [],
    },
    {
      id: 'original',
      actions: idle(file) && file.originalKept
        ? [
            { id: 'restore', label: 'Restore original', icon: <RotateCcw className="h-4 w-4" />, onSelect: () => setConfirming({ action: 'restore', file }) },
            { id: 'delete-original', label: 'Delete original', icon: <Trash2 className="h-4 w-4" />, destructive: true, onSelect: () => setConfirming({ action: 'delete-original', file }) },
          ]
        : [],
    },
    {
      id: 'destructive',
      actions: canDelete(file)
        ? [{ id: 'delete', label: 'Delete video', icon: <Trash2 className="h-4 w-4" />, destructive: true, onSelect: () => setConfirming({ action: 'delete', file }) }]
        : [],
    },
  ];

  const swipeFor = (file: ArchiveFile): { leftAction?: SwipeAction; rightAction?: SwipeAction } => ({
    leftAction: canManage
      ? {
          label: file.keepForever ? 'Unpin' : 'Keep',
          icon: file.keepForever ? <PinOff className="h-4 w-4" /> : <Pin className="h-4 w-4" />,
          className: 'bg-primary text-primary-foreground',
          onAction: () => keepForever.mutate({ file, keep: !file.keepForever }),
        }
      : undefined,
    rightAction: canDelete(file)
      ? {
          label: 'Delete',
          icon: <Trash2 className="h-4 w-4" />,
          className: 'bg-destructive text-destructive-foreground',
          onAction: () => setConfirming({ action: 'delete', file }),
        }
      : undefined,
  });

  const copy = confirming && CONFIRMATIONS[confirming.action];
  const bulk = deleting && describeBulkDelete(deleting.files, deleting.skipped);

  return {
    canManage,
    marks,
    canReencode,
    idle,
    canDelete,
    groupsFor,
    swipeFor,
    setKeepForever: (file: ArchiveFile, keep: boolean) => keepForever.mutate({ file, keep }),
    reencode: (file: ArchiveFile, when: 'now' | 'tonight') => reencode.mutate({ file, when }),
    reencoding: reencode.isPending,
    ask: (action: Confirming['action'], file: ArchiveFile) => setConfirming({ action, file }),
    /** Asks first, naming the size and anything set to Keep forever. Files with a job on them are left out. */
    deleteMany: (files: ArchiveFile[], onDone: () => void) => {
      const free = files.filter(canDelete);
      if (free.length > 0) setDeleting({ files: free, skipped: files.length - free.length, onDone });
    },
    dialogs: (
      <>
        <ConfirmDialog
          open={confirming !== null}
          onOpenChange={(open) => { if (!open && !confirm.isPending) setConfirming(null); }}
          title={copy?.title ?? ''}
          description={confirming && copy ? copy.description(confirming.file) : undefined}
          confirmLabel={copy?.confirmLabel ?? 'Confirm'}
          destructive={confirming?.action !== 'restore'}
          busy={confirm.isPending}
          onConfirm={() => { if (confirming) confirm.mutate(confirming); }}
        />
        <ConfirmDialog
          open={deleting !== null}
          onOpenChange={(open) => { if (!open && !deleteMany.isPending) setDeleting(null); }}
          title={deleting?.files.length === 1 ? 'Delete 1 video?' : `Delete ${deleting?.files.length ?? 0} videos?`}
          description={bulk && (
            <>
              <span className="block font-medium text-foreground">{bulk.size}</span>
              {bulk.keepForever && <span className="mt-2 block font-medium text-amber-400 light:text-amber-700">{bulk.keepForever}</span>}
              {bulk.skipped && <span className="mt-2 block">{bulk.skipped}</span>}
              <span className="mt-2 block">Removed from the disk and from Jellyfin, with subtitles, any chat and any kept original. This cannot be undone.</span>
            </>
          )}
          confirmLabel="Delete"
          destructive
          busy={deleteMany.isPending}
          onConfirm={() => { if (deleting) deleteMany.mutate(deleting); }}
        />
        {marks.dialog}
      </>
    ),
  };
}

export type FileActions = ReturnType<typeof useFileActions>;
