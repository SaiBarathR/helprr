'use client';

import { use, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'next/navigation';
import { AlertTriangle, ChevronRight, Download, ExternalLink, MoreHorizontal, Play, Trash2 } from 'lucide-react';
import { formatDate } from '@/lib/date-format';
import Link from '@/components/ui/app-link';
import { PageHeader } from '@/components/layout/page-header';
import { useMe, hasCapability } from '@/components/permission-provider';
import { HeroImage } from '@/components/media/hero-image';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Drawer, DrawerContent, DrawerDescription, DrawerHeader, DrawerTitle } from '@/components/ui/drawer';
import { ErrorState } from '@/components/ui/error-state';
import { NotFoundState } from '@/components/ui/not-found-state';
import { Progress } from '@/components/ui/progress';
import { QuickContextMenu } from '@/components/ui/quick-context-menu';
import { Skeleton } from '@/components/ui/skeleton';
import { ActionsMenu } from '@/components/creators/actions-menu';
import { ClampedText } from '@/components/creators/clamped-text';
import { DownloadSheet } from '@/components/twitch/download-sheet';
import { CreatorAvatar } from '@/components/creators/creator-avatar';
import { daysUntil, formatDuration, jobBadge, stageLabel, startsLabel, VIDEO_TYPE_LABELS, type CreatorVideoItem } from '@/components/creators/types';
import { useVideoActions } from '@/components/creators/use-video-actions';
import { useSeenOnOpen } from '@/components/creators/use-video-states';
import { toCachedImageSrc } from '@/lib/image';
import { loadFailure } from '@/lib/network-error';
import { ApiError, isNotFound } from '@/lib/query-fetch';
import { cn } from '@/lib/utils';

type VideoDetail = CreatorVideoItem & {
  seenRecorded: boolean;
  autoDownload: { enabled: boolean; reason: string; trace: Record<string, string> };
};

const POLICY_FIELDS: Record<string, string> = {
  autoDownload: 'Download automatically',
  notify: 'Notify about new videos',
  quality: 'Quality',
  chat: 'Archive chat',
  chapters: 'Chapters from games',
  reencode: 'Re-encode at night',
  keepForever: 'Keep forever',
  keepLatest: 'Keep the latest',
  deleteAfterDays: 'Delete after days',
  deleteAfterWatchedDays: 'Delete after watched',
  conditions: 'Conditions',
};

const POLICY_LAYERS: Record<string, string> = {
  builtIn: 'Default',
  global: 'Global rules',
  type: 'Video type rules',
  streamer: 'Streamer rules',
  streamerType: 'Streamer type rules',
  manual: 'This download',
};

function autoDownloadReason(reason: string): string {
  if (reason === 'master-switch') return 'Auto-download is off in Settings';
  const layer = /^(on|off) in (\w+)$/.exec(reason);
  if (layer) return `${layer[1] === 'on' ? 'On' : 'Off'} in ${(POLICY_LAYERS[layer[2]] ?? layer[2]).toLowerCase()}`;
  return reason.charAt(0).toUpperCase() + reason.slice(1);
}

function FactRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between border-b border-border/40 py-2.5 last:border-b-0">
      <span className="shrink-0 text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</span>
      <span className="ml-4 truncate text-right text-sm">{value}</span>
    </div>
  );
}

function statusOf(video: VideoDetail): { label: string; className: string; variant?: 'secondary' } {
  // A job that has not started is not Downloading: the same words and colours as the Queue.
  if (video.activeJob) return { ...jobBadge(video.activeJob), variant: 'secondary' };
  if (video.downloaded) return { label: 'Downloaded', className: 'bg-green-500/20 text-green-400 border-green-500/30' };
  if (video.availability === 'RECORDING') return { label: 'Recording', className: 'bg-red-500/20 text-red-400 border-red-500/30' };
  return { label: 'Not downloaded', className: 'bg-foreground/10 text-muted-foreground border-border' };
}

export default function TwitchVodPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const me = useMe();
  // A push lands here with ?download=1, so the sheet is already open.
  const [sheetOpen, setSheetOpen] = useState(useSearchParams().get('download') === '1');
  const [whyOpen, setWhyOpen] = useState(false);

  const query = useQuery({
    queryKey: ['twitch', 'video', id],
    queryFn: async ({ signal }) => {
      const res = await fetch(`/api/twitch/videos/${id}`, { signal });
      if (!res.ok) throw new ApiError(res.status, 'Failed to load video');
      return (await res.json()) as VideoDetail;
    },
    refetchInterval: (state) => (state.state.data?.activeJob ? 5_000 : false),
    refetchIntervalInBackground: false,
  });
  const video = query.data;

  const actions = useVideoActions(video ? [video] : []);
  useSeenOnOpen('twitch', video);

  const failure = loadFailure(query, "Couldn't load this video");
  if (failure) {
    return (
      <div className="animate-content-in">
        <PageHeader title="Video" backHref="/twitch" />
        {isNotFound(query.error)
          ? <NotFoundState message="Video not found" />
          : <ErrorState message={failure} onRetry={() => void query.refetch()} />}
      </div>
    );
  }
  if (!video) {
    return (
      <>
        <PageHeader title="Video" backHref="/twitch" />
        <div className="space-y-4">
          <Skeleton className="-mx-2 h-[220px] rounded-none md:-mx-6" />
          <Skeleton className="h-6 w-3/4" />
          <Skeleton className="h-4 w-1/2" />
          <Skeleton className="h-10 w-full rounded-full" />
        </div>
      </>
    );
  }

  const thumbnail = toCachedImageSrc(video.thumbnailUrl, undefined, { width: 1280 });
  const expiresIn = daysUntil(video.estimatedExpiresAt);
  const mutedSegments = video.mutedSegments ?? [];
  const muted = mutedSegments.reduce((total, segment) => total + segment.duration, 0);
  const status = statusOf(video);
  const groups = actions.groupsFor(video);
  const canDelete = hasCapability(me, 'twitch.manage') && Boolean(video.fileId) && !video.activeJob;
  const canDownload = hasCapability(me, 'twitch.download') && !video.downloaded && !video.activeJob && video.availability === 'PUBLISHED';
  const twitchUrl = `https://www.twitch.tv/videos/${video.externalId}`;
  const progress = Math.round((video.activeJob?.progress ?? 0) * 100);

  return (
    <>
      <PageHeader
        title={video.title}
        backHref="/twitch"
        rightContent={(
          <ActionsMenu
            label={`${video.title} actions`}
            groups={groups}
            className="flex h-11 w-10 items-center justify-center text-primary"
            icon={<MoreHorizontal className="h-5 w-5" />}
          />
        )}
      />
      <div className="@container animate-content-in">
        {/* Phones stack everything under a full-bleed hero. Once the content area
            is wide (56rem, so the sidebar counts, as on the other detail pages)
            the thumbnail sits on the left with the title, facts and actions beside
            it, and the description and chapters run full width below. The dense
            flow keeps the right column in DOM order; its last row soaks up the
            thumbnail's height. */}
        <div className="space-y-6 @4xl:grid @4xl:grid-flow-row-dense @4xl:grid-cols-[minmax(0,1fr)_24rem] @4xl:grid-rows-[auto_auto_auto_1fr] @4xl:gap-x-8 @4xl:gap-y-5 @4xl:space-y-0 @4xl:pt-3">
          <div className="-mx-2 md:-mx-6 @4xl:contents">
            <div className="relative h-[220px] w-full overflow-hidden bg-muted/40 md:h-[300px] @4xl:col-start-1 @4xl:row-span-4 @4xl:row-start-1 @4xl:h-auto @4xl:aspect-video @4xl:self-start @4xl:rounded-xl">
              {thumbnail && <HeroImage src={thumbnail} alt="" fill sizes="(min-width: 1024px) 66vw, 100vw" className="object-cover" priority unoptimized />}
              <div className="absolute inset-0 bg-gradient-to-t from-background via-background/40 to-transparent light:via-background/25 @4xl:hidden" />
            </div>
            <div className="relative -mt-[72px] flex gap-3.5 px-2 md:px-6 @4xl:col-start-2 @4xl:mt-0 @4xl:px-0">
              <QuickContextMenu label={`${video.title} actions`} groups={groups}>
                <Link href={`/twitch/streamers/${video.creator.id}`} aria-label={video.creator.displayName} className="block shrink-0 self-end">
                  <CreatorAvatar url={video.creator.profileImageUrl} size={64} className="shadow-lg ring-1 ring-border/20" />
                </Link>
              </QuickContextMenu>
              <div className="min-w-0 flex-1">
                <Badge variant={status.variant ?? 'outline'} className={cn('mb-1.5 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide', status.className)}>
                  {status.label}
                </Badge>
                <h1 className="line-clamp-3 text-xl font-bold leading-tight">{video.title}</h1>
                <p className="mt-1 truncate text-sm text-muted-foreground">
                  <Link href={`/twitch/streamers/${video.creator.id}`}>{video.creator.displayName}</Link>
                  {' · '}{formatDate(new Date(video.sourceCreatedAt))}{' · '}{formatDuration(video.durationSeconds)}
                </p>
              </div>
            </div>
          </div>

          <div className="flex flex-col gap-6 @4xl:contents">
            {video.activeJob && (
              <Link href="/twitch/queue" className="block rounded-xl border border-primary/20 bg-primary/[0.04] px-3 py-2.5 @4xl:col-start-2">
                <span className="flex items-center gap-2 text-sm font-medium">
                  <Download className="h-4 w-4 shrink-0 text-primary" />
                  <span className="min-w-0 flex-1 truncate">{video.activeJob.stage ? stageLabel(video.activeJob.stage) : startsLabel(video.activeJob) ?? 'In the queue'}</span>
                  <span className="text-xs tabular-nums text-muted-foreground">{progress}%</span>
                  <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
                </span>
                <Progress value={progress} className="mt-2 h-1.5" />
              </Link>
            )}

            <div className="@4xl:col-start-2">
              <FactRow label="Type" value={VIDEO_TYPE_LABELS[video.type]} />
              {video.category && <FactRow label="Category" value={video.category} />}
              <FactRow label="Views" value={video.viewCount.toLocaleString()} />
              {video.fileId && (
                <Link href={`/twitch/library/${video.fileId}`} className="flex items-center justify-between border-b border-border/40 py-2.5">
                  <span className="shrink-0 text-xs font-medium uppercase tracking-wide text-muted-foreground">File</span>
                  <span className="ml-4 flex min-w-0 items-center gap-1 text-sm">
                    <span className="truncate">Size, re-encoding, cleanup</span>
                    <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
                  </span>
                </Link>
              )}
              {expiresIn !== null && expiresIn >= 0 && !video.downloaded && (
                <FactRow label="Expires" value={expiresIn === 0 ? 'Today, estimated' : `In ${expiresIn} ${expiresIn === 1 ? 'day' : 'days'}, estimated`} />
              )}
              <button type="button" onClick={() => setWhyOpen(true)} className="flex w-full items-center justify-between py-2.5 text-left">
                <span className="shrink-0 text-xs font-medium uppercase tracking-wide text-muted-foreground">Auto-download</span>
                <span className="ml-4 flex min-w-0 items-center gap-1 text-sm">
                  <span className="truncate">{video.autoDownload.enabled ? 'Would save' : 'Would skip'}</span>
                  <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
                </span>
              </button>
            </div>

            {video.description && (
              <div className="@4xl:col-span-2">
                <ClampedText text={video.description} className="whitespace-pre-wrap" />
              </div>
            )}

            <div className="flex flex-col gap-3 @4xl:col-start-2">
              {muted > 0 && (
                <div className="flex items-start gap-2.5 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-sm text-amber-300">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <div className="min-w-0">
                    <p>Twitch muted {formatDuration(muted)} of the audio. It cannot be recovered.</p>
                    <p className="mt-0.5 text-xs tabular-nums opacity-80">
                      {mutedSegments.map((segment) => `${formatDuration(segment.offset)}–${formatDuration(segment.offset + segment.duration)}`).join(', ')}
                    </p>
                  </div>
                </div>
              )}
              {video.jellyfinItemId ? (
                <Button asChild className="h-10 w-full rounded-full">
                  <Link href={`/jellyfin/library/item/${video.jellyfinItemId}`}><Play className="mr-2 h-4 w-4 fill-current" />Play</Link>
                </Button>
              ) : canDownload && (
                <Button className="h-10 w-full rounded-full" onClick={() => setSheetOpen(true)}>
                  <Download className="mr-2 h-4 w-4" />Download
                </Button>
              )}
              <div className="flex gap-3">
                <Button asChild variant="secondary" className="h-10 flex-1 rounded-full">
                  <a href={twitchUrl} target="_blank" rel="noopener noreferrer"><ExternalLink className="mr-2 h-4 w-4" />Open on Twitch</a>
                </Button>
                {canDelete && (
                  <Button variant="secondary" className="h-10 flex-1 rounded-full text-destructive" onClick={() => actions.deleteFiles([video])}>
                    <Trash2 className="mr-2 h-4 w-4" />Delete the file
                  </Button>
                )}
              </div>
            </div>

            {(video.chapters?.length ?? 0) > 0 && (
              <section aria-label="Chapters" className="@4xl:col-span-2">
                <h2 className="mb-2 text-base font-semibold">Chapters</h2>
                <div className="divide-y divide-border/50 overflow-hidden rounded-xl bg-card">
                  {video.chapters!.map((chapter) => (
                    <div key={`${chapter.start}-${chapter.title}`} className="flex items-center gap-3 px-3 py-2.5">
                      <span className="w-14 shrink-0 text-xs tabular-nums text-muted-foreground">{formatDuration(chapter.start)}</span>
                      <span className="min-w-0 truncate text-sm">{chapter.title}</span>
                    </div>
                  ))}
                </div>
              </section>
            )}
          </div>
        </div>
      </div>

      <Drawer open={whyOpen} onOpenChange={setWhyOpen}>
        <DrawerContent>
          <DrawerHeader>
            <DrawerTitle>{video.autoDownload.enabled ? 'Auto-download would save this' : 'Auto-download would skip this'}</DrawerTitle>
            <DrawerDescription>{autoDownloadReason(video.autoDownload.reason)}</DrawerDescription>
          </DrawerHeader>
          <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-6">
            <div className="grouped-section-content overflow-hidden">
              {Object.entries(video.autoDownload.trace).map(([field, layer]) => (
                <div key={field} className="grouped-row gap-3">
                  <span className="min-w-0 truncate text-sm">{POLICY_FIELDS[field] ?? field}</span>
                  <span className="shrink-0 text-sm text-muted-foreground">{POLICY_LAYERS[layer] ?? layer}</span>
                </div>
              ))}
            </div>
          </div>
        </DrawerContent>
      </Drawer>

      {actions.sheet}
      {canDownload && <DownloadSheet video={video} open={sheetOpen} onOpenChange={setSheetOpen} />}
    </>
  );
}
