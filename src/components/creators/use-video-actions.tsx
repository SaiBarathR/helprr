'use client';

import { useState } from 'react';
import { useMutation, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { CheckCircle2, Download, ExternalLink, EyeOff, HardDrive, Info, Play, Trash2, User, Zap } from 'lucide-react';
import { toast } from 'sonner';
import { useAppRouter as useRouter } from '@/components/layout/navigation-provider';
import { useMe, hasCapability } from '@/components/permission-provider';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import type { ContextActionGroup } from '@/components/ui/quick-context-menu';
import type { SwipeAction } from '@/components/ui/swipe-row';
import { DownloadSheet } from '@/components/twitch/download-sheet';
import { YoutubeDownloadSheet } from '@/components/youtube/download-sheet';
import { deleteFiles, deleteMessage, nothingDeleted } from './delete-files';
import type { FeedGroupPage } from './feed-groups';
import { canChooseDownload, type CreatorVideoItem, type CreatorVideoPage } from './types';
import { useCreatorPlatform } from './platform';
import { useMarkVideos, type MarkTarget } from './use-mark-videos';
import { useVideoStates } from './use-video-states';

async function post(url: string, body: unknown) {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error || 'Request failed');
}

// Feed pages are the infinite list, the list by channel, or a single shelf.
function withoutVideo(videoId: string) {
  const keep = (video: CreatorVideoItem) => video.id !== videoId;
  const drop = (page: CreatorVideoPage | FeedGroupPage) => ('groups' in page
    ? { ...page, groups: page.groups.map((group) => ({ ...group, videos: group.videos.filter(keep) })) }
    : { ...page, videos: page.videos.filter(keep) });
  return (data: InfiniteData<CreatorVideoPage | FeedGroupPage> | CreatorVideoPage | undefined) => {
    if (!data) return data;
    return 'pages' in data ? { ...data, pages: data.pages.map(drop) } : drop(data);
  };
}

/** What every video can do, on any surface, and the sheet and dialog they share. `videos` is every one the page shows. */
export function useVideoActions(videos: CreatorVideoItem[]) {
  const platform = useCreatorPlatform();
  const queryClient = useQueryClient();
  const router = useRouter();
  const me = useMe();
  const canDownload = platform.downloads && hasCapability(me, platform.canDownload);
  const canManage = hasCapability(me, platform.canManage);
  const [sheetVideo, setSheetVideo] = useState<CreatorVideoItem | null>(null);
  const Sheet = platform.id === 'youtube' ? YoutubeDownloadSheet : DownloadSheet;
  const refresh = () => void queryClient.invalidateQueries({ queryKey: [platform.id] });
  const fail = (error: Error) => toast.error(error.message);

  const marks = useMarkVideos();
  const states = useVideoStates(videos);
  const markTarget = (video: CreatorVideoItem): MarkTarget => ({
    id: video.id,
    jellyfinItemId: states[video.id]?.hiddenInJellyfin ? null : video.jellyfinItemId,
    seen: states[video.id]?.seen ?? video.seen,
    watched: states[video.id]?.watched ?? false,
  });

  const [deleting, setDeleting] = useState<{ videos: CreatorVideoItem[]; onDone?: () => void } | null>(null);
  const removeFiles = useMutation({
    mutationFn: ({ videos: chosen }: { videos: CreatorVideoItem[]; onDone?: () => void }) => deleteFiles(platform, chosen.flatMap((video) => video.fileId ?? [])),
    onSuccess: (outcome, { onDone }) => {
      const { ok, text } = deleteMessage(outcome);
      if (ok) toast.success(text);
      else toast.error(text);
      setDeleting(null);
      if (!nothingDeleted(outcome)) onDone?.();
      refresh();
    },
    onError: fail,
  });

  const quick = useMutation({
    // No options: the rules for this video decide them.
    mutationFn: (video: CreatorVideoItem) => post(`${platform.api}/jobs`, { videoId: video.id, clientRequestId: crypto.randomUUID() }),
    onSuccess: () => {
      toast.success('Download queued');
      refresh();
    },
    onError: fail,
  });
  const setState = useMutation({
    mutationFn: ({ video, state }: { video: CreatorVideoItem; state: { hidden: boolean } }) =>
      post(`${platform.api}/videos/${video.id}/state`, state),
    onSettled: refresh,
    onError: fail,
  });

  // There is no list of hidden videos, so a stray swipe has to be recoverable here.
  const hideVideo = useMutation({
    mutationFn: (video: CreatorVideoItem) => post(`${platform.api}/videos/${video.id}/state`, { hidden: true }),
    onMutate: async (video) => {
      await queryClient.cancelQueries({ queryKey: [platform.id, 'feed'] });
      const before = queryClient.getQueriesData({ queryKey: [platform.id, 'feed'] });
      queryClient.setQueriesData({ queryKey: [platform.id, 'feed'] }, withoutVideo(video.id));
      return before;
    },
    onSuccess: (_data, video) => toast('Hidden from your feed', {
      action: { label: 'Undo', onClick: () => setState.mutate({ video, state: { hidden: false } }) },
    }),
    onSettled: refresh,
    onError: (error, _video, before) => {
      for (const [key, data] of before ?? []) queryClient.setQueryData(key, data);
      fail(error);
    },
  });
  const hide = (video: CreatorVideoItem) => hideVideo.mutate(video);

  const isDownloadable = (video: CreatorVideoItem) =>
    canDownload && !video.downloaded && !video.activeJob && video.availability === 'PUBLISHED';
  // As on the video's page: a rule's YouTube download that has not started opens the same sheet, to start it now.
  const isChoosable = (video: CreatorVideoItem) =>
    isDownloadable(video) || (canDownload && platform.id === 'youtube' && canChooseDownload(video));
  const isDeletable = (video: CreatorVideoItem) => canManage && Boolean(video.fileId) && !video.activeJob;

  const groupsFor = (video: CreatorVideoItem, onSelect?: () => void): ContextActionGroup[] => [
    {
      id: 'open',
      actions: [
        { id: 'open', label: 'View video', icon: <Info className="h-4 w-4" />, href: `${platform.videoPath}/${video.id}` },
        ...(video.jellyfinItemId
          ? [{ id: 'play', label: 'Play in Helprr', icon: <Play className="h-4 w-4" />, href: `/jellyfin/library/item/${video.jellyfinItemId}` }]
          : []),
        ...(video.fileId
          ? [{ id: 'file', label: 'File details', icon: <HardDrive className="h-4 w-4" />, href: `${platform.base}/library/${video.fileId}` }]
          : []),
        { id: 'streamer', label: video.creator.displayName, icon: <User className="h-4 w-4" />, href: `${platform.creatorsPath}/${video.creator.id}` },
      ],
    },
    {
      id: 'download',
      actions: [
        ...(isChoosable(video)
          ? [{ id: 'download', label: 'Download…', icon: <Download className="h-4 w-4" />, onSelect: () => setSheetVideo(video) }]
          : []),
        ...(isDownloadable(video)
          ? [{ id: 'quick', label: 'Quick download', icon: <Zap className="h-4 w-4" />, onSelect: () => quick.mutate(video) }]
          : []),
      ],
    },
    {
      id: 'state',
      actions: [
        ...(onSelect ? [{ id: 'select', label: 'Select', icon: <CheckCircle2 className="h-4 w-4" />, onSelect }] : []),
        marks.actionFor(markTarget(video)),
        { id: 'hide', label: 'Hide', icon: <EyeOff className="h-4 w-4" />, onSelect: () => hide(video) },
        {
          id: 'twitch',
          label: `Open on ${platform.name}`,
          icon: <ExternalLink className="h-4 w-4" />,
          href: platform.externalVideoUrl(video.externalId),
          external: true,
        },
      ],
    },
    {
      id: 'destructive',
      actions: isDeletable(video)
        ? [{ id: 'delete', label: 'Delete the file', icon: <Trash2 className="h-4 w-4" />, destructive: true, onSelect: () => setDeleting({ videos: [video] }) }]
        : [],
    },
  ];

  const swipeFor = (video: CreatorVideoItem): { leftAction?: SwipeAction; rightAction: SwipeAction } => ({
    leftAction: video.jellyfinItemId
      ? {
          label: 'Play',
          icon: <Play className="h-4 w-4" />,
          className: 'bg-primary text-primary-foreground',
          onAction: () => router.push(`/jellyfin/library/item/${video.jellyfinItemId}`),
        }
      : isDownloadable(video)
        ? {
            label: 'Download',
            icon: <Download className="h-4 w-4" />,
            className: 'bg-primary text-primary-foreground',
            onAction: () => quick.mutate(video),
          }
        : undefined,
    rightAction: isDeletable(video)
      ? {
          label: 'Delete',
          icon: <Trash2 className="h-4 w-4" />,
          className: 'bg-destructive text-destructive-foreground',
          onAction: () => setDeleting({ videos: [video] }),
        }
      : {
          label: 'Hide',
          icon: <EyeOff className="h-4 w-4" />,
          className: 'bg-muted text-foreground',
          onAction: () => hide(video),
        },
  });

  return {
    groupsFor,
    swipeFor,
    marks,
    markTarget,
    isDeletable,
    isDownloadable,
    openSheet: setSheetVideo,
    /** Asks first: this cannot be undone. `onDone` runs once something is really being deleted. */
    deleteFiles: (videos: CreatorVideoItem[], onDone?: () => void) => setDeleting({ videos: videos.filter((video) => video.fileId), onDone }),
    sheet: (
      <>
        {sheetVideo && <Sheet video={sheetVideo} open onOpenChange={(open) => { if (!open) setSheetVideo(null); }} />}
        <ConfirmDialog
          open={deleting !== null}
          onOpenChange={(open) => { if (!open && !removeFiles.isPending) setDeleting(null); }}
          title={deleting?.videos.length === 1 ? 'Delete this file?' : `Delete ${deleting?.videos.length ?? 0} files?`}
          description={`They are removed from the disk and from Jellyfin, with their ${platform.id === 'twitch' ? 'chat and subtitles' : 'captions'}. This cannot be undone.`}
          confirmLabel="Delete"
          destructive
          busy={removeFiles.isPending}
          onConfirm={() => { if (deleting) removeFiles.mutate(deleting); }}
        />
        {marks.dialog}
      </>
    ),
  };
}

export type VideoActions = ReturnType<typeof useVideoActions>;
