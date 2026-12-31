'use client';

import { useCreatorPlatform } from '@/components/creators/platform';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ChevronRight, ExternalLink, Filter, Info, Plus, RefreshCw, RotateCcw, User, X } from 'lucide-react';
import { toast } from 'sonner';
import Link from '@/components/ui/app-link';
import { useMe, hasCapability } from '@/components/permission-provider';
import { FadeInImage } from '@/components/media/fade-in-image';
import { GroupedSection } from '@/components/settings/grouped-section';
import { FilterDot } from '@/components/ui/active-filter-bar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Drawer, DrawerContent, DrawerFooter, DrawerHeader, DrawerTitle } from '@/components/ui/drawer';
import {
  ResponsiveMenu,
  ResponsiveMenuCheckboxItem,
} from '@/components/ui/responsive-menu';
import { ErrorState } from '@/components/ui/error-state';
import { ListSkeleton } from '@/components/ui/list-skeleton';
import { Progress } from '@/components/ui/progress';
import { PullToRefresh } from '@/components/ui/pull-to-refresh';
import { QuickContextMenu, type ContextActionGroup } from '@/components/ui/quick-context-menu';
import { SwipeRow, type SwipeAction } from '@/components/ui/swipe-row';
import { ActionsMenu } from '@/components/creators/actions-menu';
import { ToolbarButton, toolbarButtonClass, CreatorToolbar } from '@/components/creators/toolbar';
import { formatDuration, JOB_STATE_BADGES, stageLabel, startsLabel } from '@/components/creators/types';
import { useRouteViewState } from '@/lib/hooks/use-route-view-state';
import { formatBytes } from '@/lib/format';
import { toCachedImageSrc } from '@/lib/image';
import { loadFailure } from '@/lib/network-error';
import { backoffRefetchInterval } from '@/lib/query-fetch';
import { cn } from '@/lib/utils';
import { PageTitle } from '@/components/layout/page-title';

interface Job {
  id: string;
  kind: string;
  requestedByUserId: string | null;
  state: string;
  stage: string | null;
  chosenFormat?: string | null;
  progress: number | null;
  speedBps: number | null;
  etaSeconds: number | null;
  bytesDone: number | null;
  bytesTotal: number | null;
  errorClass: string | null;
  runAfter?: string;
  video: {
    id: string;
    externalId: string;
    title: string;
    thumbnailUrl: string | null;
    creator: { id: string; displayName: string };
  } | null;
}

interface WorkerStatus {
  online: boolean;
  seen: boolean;
  /** The failed ones name the version the worker last tried and could not install. */
  tools?: { ytdlp?: string | null; td?: string | null; ytdlpFailed?: string | null; tdFailed?: string | null };
  toolLatest?: { ytdlp?: string; td?: string };
  toolsPaused?: boolean;
  toolUpdatePending?: boolean;
  gpuAvailable?: boolean;
  reencodeWindow?: { open: boolean; start: string } | null;
  diskFreeBytes?: number | null;
}

const ACTIVE = new Set(['RUNNING']);
const WAITING = new Set(['QUEUED', 'RETRY_WAIT', 'BLOCKED']);
const DONE_SHOWN = 20;

const SECTIONS = [
  // Re-encodes and deletes run here too, so not "Downloading".
  { id: 'active', label: 'In progress' },
  { id: 'waiting', label: 'Waiting' },
  { id: 'failed', label: 'Failed' },
  { id: 'done', label: 'Done' },
] as const;

/** Only someone who manages the platform can open its settings; others are told who can help. */
const errorLabels = (name: string, canManage: boolean): Record<string, string> => ({
  auth: `${name} refused access`,
  subOnly: 'Subscribers only',
  gone: 'The video is gone',
  validation: 'The file failed its checks',
  extractor: `${name} changed something the download tool relies on`,
  transient: `Network or ${name} error`,
  disk: 'Not enough disk space',
  workerStopped: 'The worker stopped before it could finish this',
  ageRestricted: canManage
    ? 'Age-restricted. Add your spare account in Settings → YouTube.'
    : 'Age-restricted. Ask an admin.',
  blocked: 'YouTube is blocking this server for now. Downloads will try again later.',
  rateLimited: 'Too many requests. Downloads will try again later.',
  membersOnly: 'For channel members, which Helprr does not support',
  notStarted: 'Has not started yet. It will download when it is ready.',
  regionBlocked: 'YouTube does not offer this video in your country',
  cookiesExpired: canManage
    ? 'Your spare account needs signing in again in Settings → YouTube'
    : 'Sign-in expired. Ask an admin.',
});

function gb(bytes: number): string {
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

function diskSize(bytes: number): string {
  const tb = bytes / 1024 ** 4;
  return tb >= 1 ? `${tb.toFixed(1)} TB` : gb(bytes);
}

/** What cancelling a job stops, in the words the menu and the dialog use (as `jobLabel` names them). */
const CANCEL_NOUNS: Record<string, string> = {
  REENCODE: 're-encode',
  DELETE_FILES: 'delete',
  DELETE_ORIGINAL: 'delete',
  RESTORE_ORIGINAL: 'restore',
};
const cancelNoun = (job: Job) => CANCEL_NOUNS[job.kind] ?? 'download';

function JobRow({ job, onCancel, onRetry }: { job: Job; onCancel?: () => void; onRetry?: () => void }) {
  const platform = useCreatorPlatform();
  const canManage = hasCapability(useMe(), platform.canManage);
  const video = job.video;
  const progress = Math.round((job.progress ?? 0) * 100);
  const badge = JOB_STATE_BADGES[job.state] ?? { label: job.state.toLowerCase(), className: '' };
  const thumbnail = toCachedImageSrc(video?.thumbnailUrl, undefined, { width: 240 });
  const running = job.state === 'RUNNING';
  const subtitle = job.state === 'FAILED'
    ? errorLabels(platform.name, canManage)[job.errorClass ?? ''] ?? 'Failed'
    : [video?.creator.displayName, job.chosenFormat].filter(Boolean).join(' · ');
  const speed = [
    job.speedBps ? `${(job.speedBps / 1024 ** 2).toFixed(1)} MB/s` : null,
    job.bytesTotal ? formatBytes(job.bytesTotal) : null,
    job.etaSeconds ? `${formatDuration(job.etaSeconds)} left` : null,
  ].filter(Boolean).join(' · ');

  const groups: ContextActionGroup[] = [
    {
      id: 'open',
      actions: video ? [
        { id: 'open', label: 'View video', icon: <Info className="h-4 w-4" />, href: `${platform.videoPath}/${video.id}` },
        { id: 'streamer', label: video.creator.displayName, icon: <User className="h-4 w-4" />, href: `${platform.creatorsPath}/${video.creator.id}` },
        { id: 'external', label: `Open on ${platform.name}`, icon: <ExternalLink className="h-4 w-4" />, href: platform.externalVideoUrl(video.externalId), external: true },
      ] : [],
    },
    {
      id: 'job',
      actions: [
        ...(onRetry ? [{ id: 'retry', label: 'Retry', icon: <RotateCcw className="h-4 w-4" />, onSelect: onRetry }] : []),
        ...(onCancel ? [{ id: 'cancel', label: `Cancel ${cancelNoun(job)}`, icon: <X className="h-4 w-4" />, destructive: true, onSelect: onCancel }] : []),
      ],
    },
  ];
  const leftAction: SwipeAction | undefined = onRetry
    ? { label: 'Retry', icon: <RotateCcw className="h-4 w-4" />, className: 'bg-primary text-primary-foreground', onAction: onRetry }
    : undefined;
  const rightAction: SwipeAction | undefined = onCancel
    ? { label: 'Cancel', icon: <X className="h-4 w-4" />, className: 'bg-destructive text-destructive-foreground', onAction: onCancel }
    : undefined;

  const body = (
    <>
      <span className="relative block aspect-video w-20 shrink-0 overflow-hidden rounded-md bg-muted">
        {thumbnail && <FadeInImage src={thumbnail} alt="" fill sizes="80px" className="object-cover" unoptimized />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">{video?.title ?? 'Video'}</span>
        <span className="mt-1 flex min-w-0 items-center gap-1.5">
          <Badge variant="secondary" className={cn('shrink-0 px-1.5 py-0 text-[10px]', badge.className)}>{running && job.stage ? stageLabel(job.stage) : startsLabel(job) ?? badge.label}</Badge>
          <span className={cn('min-w-0 text-[11px] text-muted-foreground', job.state !== 'FAILED' && 'truncate')}>{subtitle}</span>
        </span>
        {running && (
          <>
            <span className="mt-2 flex items-center gap-2">
              <Progress value={progress} className="h-1.5 flex-1" />
              <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground">{progress}%</span>
            </span>
            {speed && <span className="mt-1 block truncate text-[10px] text-muted-foreground">{speed}</span>}
          </>
        )}
      </span>
    </>
  );

  return (
    <SwipeRow contentClassName="bg-card" leftAction={leftAction} rightAction={rightAction}>
      <div className="flex items-center">
        <QuickContextMenu label={`${video?.title ?? 'Download'} actions`} groups={groups}>
          {video ? (
            <Link href={`${platform.videoPath}/${video.id}`} className="flex min-w-0 flex-1 items-center gap-3 py-2.5 pl-3 active:bg-foreground/5">{body}</Link>
          ) : (
            <div className="flex min-w-0 flex-1 items-center gap-3 py-2.5 pl-3">{body}</div>
          )}
        </QuickContextMenu>
        <ActionsMenu
          label={`Actions for ${video?.title ?? 'this download'}`}
          groups={groups}
          className="flex h-11 w-9 shrink-0 items-center justify-center text-muted-foreground"
        />
      </div>
    </SwipeRow>
  );
}

function WorkerRow({ label, value, tone }: { label: string; value: React.ReactNode; tone?: string }) {
  return (
    <div className="grouped-row gap-3">
      <span className="shrink-0 text-sm">{label}</span>
      <span className={cn('min-w-0 truncate text-sm text-muted-foreground', tone)}>{value}</span>
    </div>
  );
}

export function CreatorQueuePage() {
  const platform = useCreatorPlatform();
  const queryClient = useQueryClient();
  const me = useMe();
  const canManage = hasCapability(me, platform.canManage);
  const canDownload = hasCapability(me, platform.canDownload);
  // The same rule as the cancel and retry routes.
  const owns = (job: Job) => canDownload && job.requestedByUserId === me?.id;
  const canCancel = (job: Job) => canManage || owns(job);
  const canRetry = (job: Job) => canManage || (job.kind === 'DOWNLOAD' && owns(job));
  const [section, setSection] = useRouteViewState('section', '');
  const [workerOpen, setWorkerOpen] = useState(false);
  const [cancelling, setCancelling] = useState<Job | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: [platform.id] });

  const jobsQuery = useQuery({
    queryKey: [platform.id, 'jobs'],
    queryFn: async ({ signal }) => {
      const res = await fetch(`${platform.api}/jobs`, { signal });
      if (!res.ok) throw new Error('Failed to load the queue');
      return (await res.json()) as { jobs: Job[] };
    },
    refetchInterval: (query) => {
      const anyActive = query.state.data?.jobs.some((job) => ACTIVE.has(job.state) || WAITING.has(job.state));
      return anyActive ? backoffRefetchInterval(2_000)(query) : 15_000;
    },
    refetchIntervalInBackground: false,
  });
  const failure = loadFailure(jobsQuery, "Couldn't load the queue");
  const jobs = jobsQuery.data?.jobs ?? [];

  const workerQuery = useQuery({
    queryKey: [platform.id, 'worker'],
    queryFn: async ({ signal }) => {
      const res = await fetch(`${platform.api}/worker`, { signal });
      if (!res.ok) throw new Error('Failed to load the worker');
      return (await res.json()) as WorkerStatus;
    },
    refetchInterval: backoffRefetchInterval(15_000),
    refetchIntervalInBackground: false,
  });
  const worker = workerQuery.data;
  const workerLabel = worker?.online ? 'Online' : worker?.seen ? 'Offline' : 'Not started';

  const updateAvailable = Boolean(worker?.tools && worker.toolLatest && (
    (worker.toolLatest.ytdlp && worker.toolLatest.ytdlp !== worker.tools.ytdlp)
    || (worker.toolLatest.td && worker.toolLatest.td !== worker.tools.td)
  ));
  const tools = [
    { label: 'yt-dlp', active: worker?.tools?.ytdlp, failed: worker?.tools?.ytdlpFailed },
    { label: 'TwitchDownloader', active: worker?.tools?.td, failed: worker?.tools?.tdFailed },
  ];
  // One with an older version still works, so only the worker's details name that failure.
  const missing = tools.filter((tool) => tool.failed && !tool.active);
  const updateTools = useMutation({
    mutationFn: async () => {
      const res = await fetch(`${platform.api}/worker/tools`, { method: 'POST' });
      if (!res.ok) throw new Error('Could not ask for an update');
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: [platform.id, 'worker'] }),
    onError: (error) => toast.error(error.message),
  });

  const act = useMutation({
    mutationFn: async ({ id, action }: { id: string; action: 'cancel' | 'retry' }) => {
      const res = await fetch(`${platform.api}/jobs/${id}/${action}`, { method: 'POST' });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || `Could not ${action}`);
    },
    onSuccess: () => {
      setCancelling(null);
      void queryClient.invalidateQueries({ queryKey: [platform.id, 'jobs'] });
    },
    onError: (error) => toast.error(error.message),
  });

  const grouped: Record<(typeof SECTIONS)[number]['id'], Job[]> = {
    active: jobs.filter((job) => ACTIVE.has(job.state)),
    waiting: jobs.filter((job) => WAITING.has(job.state)),
    failed: jobs.filter((job) => job.state === 'FAILED'),
    done: jobs.filter((job) => job.state === 'DONE').slice(0, DONE_SHOWN),
  };
  const shown = SECTIONS.filter((item) => (!section || section === item.id) && grouped[item.id].length > 0);
  const updateLabel = worker?.toolUpdatePending ? 'Updating…' : updateAvailable ? 'Update' : 'Try again';

  return (
    <div className="space-y-3 animate-content-in">
      <PullToRefresh onRefresh={refresh} />
      <PageTitle>{platform.name} queue</PageTitle>
      <CreatorToolbar
        active="queue"
        actions={(
          <>
            <ResponsiveMenu
              title="Filter"
              titleInDropdown
              closeOnPick
              contentClassName="w-48"
              trigger={(
                <button className={toolbarButtonClass()} aria-label={`Filter: ${SECTIONS.find((item) => item.id === section)?.label ?? 'All'}`}>
                  <Filter className="h-5 w-5" />
                  <FilterDot active={Boolean(section)} />
                </button>
              )}
            >
              <ResponsiveMenuCheckboxItem checked={!section} onCheckedChange={() => setSection('')}>All</ResponsiveMenuCheckboxItem>
              {SECTIONS.map((item) => (
                <ResponsiveMenuCheckboxItem key={item.id} checked={section === item.id} onCheckedChange={() => setSection(item.id)}>
                  {item.label} ({grouped[item.id].length})
                </ResponsiveMenuCheckboxItem>
              ))}
            </ResponsiveMenu>
            <ToolbarButton label="Refresh" disabled={jobsQuery.isRefetching} onClick={() => void refresh()}>
              <RefreshCw className={`h-5 w-5 ${jobsQuery.isRefetching ? 'animate-spin' : ''}`} />
            </ToolbarButton>
          </>
        )}
        trailing={canDownload ? (
          <ToolbarButton label="Download a video" href={`${platform.base}/queue/add`} filled>
            <Plus className="h-5 w-5" />
          </ToolbarButton>
        ) : undefined}
      >
        <button
          type="button"
          onClick={() => setWorkerOpen(true)}
          className="flex h-9 w-full items-center gap-2 rounded-lg px-2 text-sm hover:bg-accent active:bg-accent/80"
        >
          <span className={cn('h-2 w-2 shrink-0 rounded-full', worker?.online ? 'bg-green-500' : 'bg-red-500')} />
          <span className="shrink-0">{worker ? workerLabel : 'Worker'}</span>
          {worker?.diskFreeBytes != null && (
            <span className="ml-auto min-w-0 truncate text-xs text-muted-foreground">{diskSize(worker.diskFreeBytes)} free</span>
          )}
          <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
        </button>
      </CreatorToolbar>

      {worker?.toolsPaused && (
        <div className="flex items-center gap-2.5 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-sm text-amber-300">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <p className="min-w-0 flex-1">Downloads are paused: several failed the same way.</p>
          {canManage && (
            <Button variant="ghost" size="sm" disabled={worker.toolUpdatePending || updateTools.isPending} onClick={() => updateTools.mutate()}>
              {updateLabel}
            </Button>
          )}
        </div>
      )}

      {worker?.online && missing.length > 0 && (
        <div className="flex items-center gap-2.5 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-sm text-amber-300">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <p className="min-w-0 flex-1">
            Downloads wait: could not install {missing.map((tool) => `${tool.label} ${tool.failed}`).join(' and ')}. Helprr tries again every half hour.
            {canManage && ` If you pinned a version, check it in ${platform.name} settings.`}
          </p>
        </div>
      )}

      {jobsQuery.isLoading ? (
        <ListSkeleton count={5} />
      ) : failure ? (
        <ErrorState message={failure} onRetry={() => void jobsQuery.refetch()} />
      ) : shown.length === 0 ? (
        <div className="rounded-xl bg-card p-8 text-center text-muted-foreground">
          <p>{section ? 'Nothing here.' : 'The queue is empty.'}</p>
        </div>
      ) : (
        shown.map((item) => (
          <GroupedSection key={item.id} title={item.label} className="mb-3">
            <div className="divide-y divide-border/50 overflow-hidden rounded-xl">
              {grouped[item.id].map((job) => (
                <JobRow
                  key={job.id}
                  job={job}
                  onCancel={(item.id === 'active' || item.id === 'waiting') && canCancel(job) ? () => setCancelling(job) : undefined}
                  onRetry={item.id === 'failed' && canRetry(job) ? () => act.mutate({ id: job.id, action: 'retry' }) : undefined}
                />
              ))}
            </div>
          </GroupedSection>
        ))
      )}

      <Drawer open={workerOpen} onOpenChange={setWorkerOpen}>
        <DrawerContent>
          <DrawerHeader><DrawerTitle>Download worker</DrawerTitle></DrawerHeader>
          <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-2">
            <div className="grouped-section-content overflow-hidden">
              <WorkerRow label="Status" value={workerLabel} tone={worker?.online ? 'text-green-400' : 'text-red-400'} />
              {worker?.diskFreeBytes != null && <WorkerRow label="Free on the library disk" value={diskSize(worker.diskFreeBytes)} />}
              {tools.map(({ label, active, failed }) => (active || failed) && (
                <WorkerRow
                  key={label}
                  label={label}
                  value={!failed ? active! : active ? `${active}, could not install ${failed}` : `Could not install ${failed}`}
                  tone={failed ? 'text-amber-400 light:text-amber-700' : undefined}
                />
              ))}
              {worker?.seen && <WorkerRow label="Graphics" value={worker.gpuAvailable ? 'Intel GPU ready' : 'No GPU'} />}
              {worker?.reencodeWindow && (
                <WorkerRow label="Re-encode" value={worker.reencodeWindow.open ? 'Window open' : `From ${worker.reencodeWindow.start}`} />
              )}
              {canManage && (
                <Link href={`/settings/${platform.id}`} className="grouped-row gap-3 active:bg-foreground/5">
                  <span className="text-sm">{platform.name} settings</span>
                  <ChevronRight className="h-4 w-4 text-muted-foreground" />
                </Link>
              )}
            </div>
          </div>
          {canManage && updateAvailable && (
            <DrawerFooter>
              <Button className="w-full" disabled={worker?.toolUpdatePending || updateTools.isPending} onClick={() => updateTools.mutate()}>
                {worker?.toolUpdatePending ? 'Updating…' : 'Update the tools'}
              </Button>
            </DrawerFooter>
          )}
        </DrawerContent>
      </Drawer>

      <ConfirmDialog
        open={cancelling !== null}
        onOpenChange={(open) => { if (!open) setCancelling(null); }}
        title={`Cancel this ${cancelling ? cancelNoun(cancelling) : 'download'}?`}
        description={cancelling?.video?.title}
        confirmLabel={`Cancel ${cancelling ? cancelNoun(cancelling) : 'download'}`}
        cancelLabel="Keep"
        destructive
        busy={act.isPending}
        onConfirm={() => { if (cancelling) act.mutate({ id: cancelling.id, action: 'cancel' }); }}
      />
    </div>
  );
}
