'use client';

import { useEffect, useState } from 'react';
import { HeroImage } from '@/components/media/hero-image';
import Link from '@/components/ui/app-link';
import { useParams, useSearchParams } from 'next/navigation';
import { useAppRouter as useRouter } from '@/components/layout/navigation-provider';
import { PageHeader } from '@/components/layout/page-header';
import { NotFoundState } from '@/components/ui/not-found-state';
import {
  Drawer, DrawerContent, DrawerHeader, DrawerTitle, DrawerDescription, DrawerClose,
} from '@/components/ui/drawer';
import {
  ResponsiveMenu,
  ResponsiveMenuActionItem,
  ResponsiveMenuLinkItem,
  ResponsiveMenuSeparator,
} from '@/components/ui/responsive-menu';
import { Badge } from '@/components/ui/badge';
import { CustomFormatChips } from '@/components/media/custom-format-chips';
import { QualityProfileSheet, QualityProfileValue } from '@/components/media/quality-profile-sheet';
import { useQualityProfiles } from '@/lib/hooks/use-reference-data';
import { Button } from '@/components/ui/button';
import { PageSpinner } from '@/components/ui/page-spinner';
import { ScheduledAlertDialog } from '@/components/scheduled-alerts/scheduled-alert-dialog';
import {
  Bell, Eye, EyeOff, MoreHorizontal, Search, RefreshCw, Trash2, Loader2, Info,
  ExternalLink, Star, Check, RotateCcw,
} from 'lucide-react';
import { toast } from 'sonner';
import { formatDistanceToNow } from 'date-fns';
import { formatDate, formatDateTime, formatTime } from '@/lib/date-format';
import { formatDownloadProtocol } from '@/lib/format';
import type { EpisodeWithFile, HistoryItem, SonarrEpisodeFile, SonarrSeries, DiscoverSeasonDetailResponse } from '@/types';
import { toCachedImageSrc } from '@/lib/image';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { queryKeys } from '@/lib/query-keys';
import { usePinInstance } from '@/lib/hooks/use-pin-instance';
import { arrMutationFetch, ensureArray, jsonFetcher } from '@/lib/query-fetch';
import { handleAuthError } from '@/lib/query-client';
import { episodesWithFileKey, patchEpisodesInCache, tvSeasonKey } from '@/lib/series-query-cache';
import { arrInteractiveSearchHref } from '@/lib/arr-edit-href';
import { useCan } from '@/components/permission-provider';
import { useWatchStatus } from '@/components/jellyfin/watch-status-provider';
import { useSeriesEpisodeWatch } from '@/components/jellyfin/use-series-episode-watch';
import { episodeKey } from '@/types/watch-status';
import { QuickContextMenu, type ContextActionGroup } from '@/components/ui/quick-context-menu';
import { isEpisodeNotAired } from '@/lib/release-state';

function formatBytes(bytes: number) {
  if (!bytes) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
}

function formatBitrate(value?: string | number): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'string') return value;
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)} mbps`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)} kbps`;
  return `${value} bps`;
}

function formatRuntime(value?: string | number): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'string') return value;
  if (!Number.isFinite(value) || value <= 0) return null;
  const totalSeconds = Math.floor(value);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}


type DrawerRow = { label: string; value: string; breakValue?: boolean };

function DetailRows({ rows }: { rows: DrawerRow[] }) {
  return (
    <div className="rounded-lg border overflow-hidden divide-y">
      {rows.map((row) => (
        <div key={`${row.label}-${row.value}`} className="flex justify-between items-start gap-4 px-4 py-2.5">
          <span className="shrink-0 text-xs text-muted-foreground uppercase tracking-wide">{row.label}</span>
          <span className={`min-w-0 text-sm text-right ${row.breakValue ? 'break-all' : '[overflow-wrap:anywhere]'}`}>{row.value}</span>
        </div>
      ))}
    </div>
  );
}

function buildEpisodeDrawerData(episodeFile: SonarrEpisodeFile): {
  infoRows: DrawerRow[];
  vidRows: DrawerRow[];
  audRows: DrawerRow[];
} {
  const mediaInfo = episodeFile.mediaInfo;
  const qualityName = episodeFile.quality?.quality?.name ?? 'Unknown';
  const fileLanguages = episodeFile.languages?.length
    ? episodeFile.languages.map((language) => language.name).join(', ')
    : episodeFile.language?.name ?? '';
  const audioLanguages = mediaInfo?.audioLanguages || fileLanguages;
  const subtitles = mediaInfo?.subtitles?.trim() ? mediaInfo.subtitles : 'None';
  const customFormatNames = (episodeFile.customFormats ?? []).map((cf) => cf.name).filter(Boolean);
  const runtime = formatRuntime(mediaInfo?.runTime);
  const videoBitrate = formatBitrate(mediaInfo?.videoBitrate);
  const audioBitrate = formatBitrate(mediaInfo?.audioBitrate);

  const infoRows: DrawerRow[] = [
    ...(episodeFile.relativePath
      ? [{ label: 'Filename', value: episodeFile.relativePath, breakValue: true }]
      : []),
    { label: 'File Size', value: formatBytes(episodeFile.size) },
    { label: 'Quality', value: qualityName },
    ...(fileLanguages ? [{ label: 'Language', value: fileLanguages }] : []),
    ...(episodeFile.customFormatScore !== undefined
      ? [{ label: 'Score', value: episodeFile.customFormatScore >= 0 ? `+${episodeFile.customFormatScore}` : String(episodeFile.customFormatScore) }]
      : []),
    ...(customFormatNames.length > 0 ? [{ label: 'Custom Formats', value: customFormatNames.join(', ') }] : []),
    ...(episodeFile.path ? [{ label: 'Path', value: episodeFile.path, breakValue: true }] : []),
  ];

  const vidRows: DrawerRow[] = [
    ...(runtime ? [{ label: 'Runtime', value: runtime }] : []),
    ...(mediaInfo?.resolution ? [{ label: 'Resolution', value: mediaInfo.resolution }] : []),
    ...(mediaInfo?.videoCodec ? [{ label: 'Codec', value: mediaInfo.videoCodec.toUpperCase() }] : []),
    ...(mediaInfo?.videoDynamicRangeType
      ? [{ label: 'Dynamic Range Type', value: mediaInfo.videoDynamicRangeType }]
      : []),
    ...(videoBitrate ? [{ label: 'Bitrate', value: videoBitrate }] : []),
    ...(mediaInfo?.videoFps !== undefined && mediaInfo.videoFps !== null
      ? [{ label: 'Framerate', value: `${mediaInfo.videoFps} fps` }]
      : []),
    ...(mediaInfo?.videoBitDepth !== undefined && mediaInfo.videoBitDepth !== null
      ? [{ label: 'Color Depth', value: `${mediaInfo.videoBitDepth} bit` }]
      : []),
    ...(mediaInfo?.scanType ? [{ label: 'Scan Type', value: mediaInfo.scanType }] : []),
  ];

  const audRows: DrawerRow[] = [
    ...(mediaInfo?.audioCodec ? [{ label: 'Codec', value: mediaInfo.audioCodec.toUpperCase() }] : []),
    ...(mediaInfo?.audioChannels !== undefined && mediaInfo.audioChannels !== null
      ? [{ label: 'Channels', value: String(mediaInfo.audioChannels) }]
      : []),
    ...(audioBitrate ? [{ label: 'Bitrate', value: audioBitrate }] : []),
    ...(audioLanguages ? [{ label: 'Languages', value: audioLanguages }] : []),
    ...(mediaInfo?.audioStreamCount !== undefined && mediaInfo.audioStreamCount !== null
      ? [{ label: 'Stream Count', value: String(mediaInfo.audioStreamCount) }]
      : []),
    ...(mediaInfo ? [{ label: 'Subtitles', value: subtitles }] : []),
  ];

  return { infoRows, vidRows, audRows };
}

function eventTypeLabel(eventType: string): string {
  switch (eventType) {
    case 'grabbed': return 'GRABBED';
    case 'downloadFolderImported':
    case 'episodeFileImported': return 'IMPORTED';
    case 'downloadFailed': return 'DOWNLOAD FAILED';
    case 'episodeFileDeleted': return 'FILE DELETED';
    case 'episodeFileRenamed': return 'RENAMED';
    default: return eventType.toUpperCase();
  }
}

function eventTypeBadgeVariant(eventType: string): 'default' | 'secondary' | 'destructive' | 'outline' {
  switch (eventType) {
    case 'grabbed': return 'secondary';
    case 'downloadFolderImported':
    case 'episodeFileImported': return 'default';
    case 'downloadFailed': return 'destructive';
    case 'episodeFileDeleted': return 'destructive';
    default: return 'outline';
  }
}

export default function EpisodeDetailPage() {
  const { id, seasonNumber: seasonNumberParam, episodeId: episodeIdParam } = useParams();
  const router = useRouter();
  const seriesId = Number(id);
  const seasonNumber = Number(seasonNumberParam);
  const episodeId = Number(episodeIdParam);
  const instance = useSearchParams().get('instance') ?? undefined;

  const [actionLoading, setActionLoading] = useState('');
  const [showDeleteDrawer, setShowDeleteDrawer] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [showScheduleAlert, setShowScheduleAlert] = useState(false);
  const [selectedHistoryItem, setSelectedHistoryItem] = useState<HistoryItem | null>(null);
  const [fileDrawerOpen, setFileDrawerOpen] = useState(false);
  const [showQualityProfile, setShowQualityProfile] = useState(false);

  const canDeleteSeries = useCan('series.delete');
  const canManageActivity = useCan('activity.manage');
  const canEditMonitoring = useCan('series.editMonitoring');
  const canScheduleAlert = useCan('scheduledAlerts.edit');
  const queryClient = useQueryClient();

  // Series shares queryKeys.detail; the episode comes from the with-file list
  // (its own key, patched in tandem with the slim list so monitor/file changes
  // mirror across the series-detail and season views).
  const seriesQuery = useQuery({
    queryKey: queryKeys.detail('sonarr', seriesId, instance),
    queryFn: jsonFetcher<SonarrSeries | null>(`/api/sonarr/${seriesId}`, instance),
    enabled: Number.isFinite(seriesId) && Number.isFinite(episodeId),
  });
  const series = seriesQuery.data ?? null;
  usePinInstance(instance, series?.instanceId);
  const { data: qualityProfiles = [] } = useQualityProfiles('sonarr', instance);
  const episodesQuery = useQuery({
    queryKey: episodesWithFileKey(seriesId, instance),
    queryFn: jsonFetcher<EpisodeWithFile[]>(`/api/sonarr/${seriesId}/episodes?includeEpisodeFile=true`, instance),
    enabled: Number.isFinite(seriesId) && Number.isFinite(episodeId),
    select: ensureArray,
  });
  const episode = (episodesQuery.data ?? []).find((e) => e.id === episodeId) ?? null;
  const episodeNumber = episode?.episodeNumber;

  const historyInstance = instance ?? series?.instanceId;
  const historyQuery = useQuery({
    // Episode ids are only unique within a Sonarr instance — scope both the
    // request and the cache key so connected instances don't collide. Without one the
    // route answers for every Sonarr, so it waits for the series to name its own.
    queryKey: ['activity', 'history', 'episode', historyInstance ?? 'default', episodeId],
    queryFn: jsonFetcher<{ records?: HistoryItem[] }>(`/api/activity/history?episodeId=${episodeId}&pageSize=50`, historyInstance),
    enabled: Number.isFinite(episodeId) && !!historyInstance,
    select: (d) => d.records ?? [],
  });
  const history = historyQuery.data ?? [];

  const loading = seriesQuery.isLoading || episodesQuery.isLoading;
  const historyLoading = historyQuery.isLoading;
  const refreshing = seriesQuery.isFetching || episodesQuery.isFetching;

  // TMDB episode still/rating (skip for anime); shares tvSeasonKey with the
  // series-detail expanded list + season page.
  const tmdbSeasonQuery = useQuery({
    queryKey: tvSeasonKey(series?.tmdbId ?? 0, seasonNumber),
    queryFn: jsonFetcher<DiscoverSeasonDetailResponse>(`/api/discover/tv/${series?.tmdbId}/season/${seasonNumber}`),
    enabled: !!series?.tmdbId && episodeNumber != null && series.seriesType !== 'anime',
    staleTime: 30 * 60_000,
  });
  const tmdbEpisode = tmdbSeasonQuery.data?.episodes.find((e) => e.episodeNumber === episodeNumber) ?? null;

  // Jellyfin watch state for this episode (shared per-series cache).
  const { episodes: episodeWatch, jellyfinSeriesId } = useSeriesEpisodeWatch({
    tvdbId: series?.tvdbId, tmdbId: series?.tmdbId, imdbId: series?.imdbId,
  });
  const { setWatched, canWrite: canSetWatched, isWriting } = useWatchStatus();
  const epWatch = episode ? episodeWatch[episodeKey(episode.seasonNumber, episode.episodeNumber)] : undefined;

  useEffect(() => {
    if (seriesQuery.isError || episodesQuery.isError) toast.error('Failed to load episode data');
  }, [seriesQuery.isError, episodesQuery.isError]);

  async function handleAutomaticSearch() {
    setActionLoading('search');
    try {
      const res = await arrMutationFetch(instance, '/api/sonarr/command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'EpisodeSearch', episodeIds: [episodeId] }),
      });
      if (!res.ok) throw new Error(`EpisodeSearch → ${res.status}`);
      toast.success('Episode search started');
    } catch (e) {
      handleAuthError(e);
      toast.error('Search failed');
    } finally {
      setActionLoading('');
    }
  }

  async function handleToggleMonitor() {
    if (!episode) return;
    setActionLoading('monitor');
    try {
      const nextMonitored = !episode.monitored;
      const res = await arrMutationFetch(instance, '/api/sonarr/episode/monitor', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ episodeIds: [episodeId], monitored: nextMonitored }),
      });
      if (res.ok) {
        patchEpisodesInCache(queryClient, seriesId, instance, [
          { episodeId, updater: (current) => ({ ...current, monitored: nextMonitored }) },
        ]);
        toast.success(episode.monitored ? 'Episode unmonitored' : 'Episode monitored');
      }
    } catch (e) {
      handleAuthError(e);
      toast.error('Failed to update');
    } finally {
      setActionLoading('');
    }
  }

  async function handleDeleteFile() {
    if (!series || !episode || !episode.episodeFileId) return;
    setDeleting(true);
    try {
      // Bulk endpoint with a single id — it validates the file belongs to this
      // series and writes a file audit record (the old /episodefile/[id] did neither).
      const deleteRes = await arrMutationFetch(instance ?? series.instanceId, '/api/sonarr/episodefile', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          seriesId,
          episodeFileIds: [episode.episodeFileId],
          mediaTitle: series.title,
        }),
      });
      if (!deleteRes.ok) {
        let message = 'Failed to delete episode file';
        try {
          const body = await deleteRes.json();
          if (typeof body?.error === 'string' && body.error) {
            message = body.error;
          }
        } catch {
          // Keep fallback message.
        }
        throw new Error(message);
      }

      toast.success('Episode file deleted');
      setShowDeleteDrawer(false);
      patchEpisodesInCache(queryClient, seriesId, instance, [
        {
          episodeId,
          updater: (current) => ({ ...current, hasFile: false, episodeFileId: 0, episodeFile: undefined }),
        },
      ]);
    } catch (error) {
      handleAuthError(error);
      const message = error instanceof Error ? error.message : 'Failed to delete file';
      toast.error(message);
    } finally {
      setDeleting(false);
    }
  }

  if (loading && (!series || !episode)) {
    return <><PageHeader title="Episode" /><PageSpinner /></>;
  }

  if (!series || !episode) {
    return <><PageHeader title="Episode" /><NotFoundState message="Episode not found" /></>;
  }

  const episodeFile = episode.episodeFile;
  const qualityProfileName = qualityProfiles.find((qp) => qp.id === series.qualityProfileId)?.name;
  const mediaInfo = episodeFile?.mediaInfo;
  const epCode = `S${String(episode.seasonNumber).padStart(2, '0')}E${String(episode.episodeNumber).padStart(2, '0')}`;
  const searchHref = arrInteractiveSearchHref(
    { kind: 'episode', seriesId: series.id, seasonNumber: episode.seasonNumber, episodeId },
    `${series.title} - ${epCode} - ${episode.title || 'TBA'}`,
    instance,
  );
  const episodeContextGroups: ContextActionGroup[] = [
    {
      id: 'state',
      actions: [
        ...(canEditMonitoring ? [{ id: 'monitor', label: episode.monitored ? 'Unmonitor episode' : 'Monitor episode', icon: episode.monitored ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />, onSelect: () => { void handleToggleMonitor(); }, disabled: actionLoading === 'monitor' }] : []),
        ...(canSetWatched && epWatch ? [{ id: 'watched', label: epWatch.played ? 'Mark as unwatched' : 'Mark as watched', icon: epWatch.played ? <RotateCcw className="h-4 w-4" /> : <Check className="h-4 w-4" />, onSelect: () => { void setWatched({ jellyfinItemId: epWatch.jellyfinItemId, played: !epWatch.played, seriesId: jellyfinSeriesId ?? undefined }); }, disabled: isWriting }] : []),
        ...(canManageActivity ? [
          { id: 'search', label: 'Automatic Search', icon: <Search className="h-4 w-4" />, onSelect: () => { void handleAutomaticSearch(); }, disabled: !!actionLoading },
          { id: 'interactive', label: 'Interactive Search', icon: <Search className="h-4 w-4" />, onSelect: () => router.push(searchHref) },
        ] : []),
      ],
    },
    {
      id: 'manage',
      actions: [
        ...(canScheduleAlert ? [{ id: 'schedule', label: 'Schedule alert…', icon: <Bell className="h-4 w-4" />, onSelect: () => setShowScheduleAlert(true) }] : []),
        ...(episodeFile ? [{ id: 'file', label: 'View file details', icon: <Info className="h-4 w-4" />, onSelect: () => setFileDrawerOpen(true) }] : []),
        ...(episode.hasFile && canDeleteSeries ? [{ id: 'delete-file', label: 'Delete File…', icon: <Trash2 className="h-4 w-4" />, onSelect: () => setShowDeleteDrawer(true), destructive: true }] : []),
      ],
    },
    {
      id: 'links',
      actions: [
        ...(series.imdbId ? [{ id: 'imdb', label: 'Open in IMDb', icon: <ExternalLink className="h-4 w-4" />, href: `https://www.imdb.com/title/${series.imdbId}`, external: true }] : []),
        ...(series.tvdbId ? [{ id: 'trakt', label: 'Open in Trakt', icon: <ExternalLink className="h-4 w-4" />, href: `https://trakt.tv/search/tvdb/${series.tvdbId}?id_type=show`, external: true }] : []),
      ],
    },
  ];

  return (
    <div className="space-y-4 animate-content-in">
      <PageHeader
        subtitle={
          <span className="flex items-center gap-1 truncate">
            <Link href={`/series/${seriesId}${instance ? `?instance=${instance}` : ''}`} className="hover:underline truncate">{series.title}</Link>
            <span className="text-muted-foreground/40 shrink-0">/</span>
            <Link href={`/series/${seriesId}/season/${seasonNumber}${instance ? `?instance=${instance}` : ''}`} className="hover:underline shrink-0">S{String(seasonNumber).padStart(2, '0')}</Link>
          </span>
        }
        title={episode.title || 'TBA'}
        backHref={`/series/${seriesId}/season/${seasonNumber}${instance ? `?instance=${instance}` : ''}`}
        rightContent={
          <div className="flex items-center gap-1">
            {refreshing && !loading && (
              <RefreshCw className="h-4 w-4 animate-spin text-muted-foreground mr-1" />
            )}
            {/* Monitor toggle — admin-gated */}
            {canEditMonitoring && (
              <button
                onClick={handleToggleMonitor}
                disabled={actionLoading === 'monitor'}
                className="min-w-[44px] min-h-[44px] flex items-center justify-center text-primary"
                aria-label="Monitored"
                aria-pressed={episode.monitored}
                title={episode.monitored ? 'Monitored' : 'Not monitored'}
              >
                {actionLoading === 'monitor' ? (
                  <Loader2 className="h-5 w-5 animate-spin" />
                ) : episode.monitored ? (
                  <Eye className="h-5 w-5" />
                ) : (
                  <EyeOff className="h-5 w-5 text-muted-foreground" />
                )}
              </button>
            )}

            {/* 3-dot menu */}
            <ResponsiveMenu
              title="More actions"
              actions
              align="end"
              trigger={(
                <button className="min-w-[44px] min-h-[44px] flex items-center justify-center text-primary" aria-label="More actions">
                  <MoreHorizontal className="h-5 w-5" />
                </button>
              )}
            >
              {series.imdbId && (
                <ResponsiveMenuLinkItem external href={`https://www.imdb.com/title/${series.imdbId}`}>
                  <ExternalLink className="h-4 w-4" />
                  Open in IMDb
                </ResponsiveMenuLinkItem>
              )}
              {series.tvdbId && (
                <ResponsiveMenuLinkItem external href={`https://trakt.tv/search/tvdb/${series.tvdbId}?id_type=show`}>
                  <ExternalLink className="h-4 w-4" />
                  Open in Trakt
                </ResponsiveMenuLinkItem>
              )}
              {canSetWatched && epWatch && (
                <>
                  <ResponsiveMenuSeparator />
                  <ResponsiveMenuActionItem
                    disabled={isWriting}
                    onSelect={() => setWatched({
                      jellyfinItemId: epWatch.jellyfinItemId,
                      played: !epWatch.played,
                      seriesId: jellyfinSeriesId ?? undefined,
                    })}
                  >
                    {epWatch.played ? <RotateCcw className="h-4 w-4" /> : <Check className="h-4 w-4" />}
                    {epWatch.played ? 'Mark as unwatched' : 'Mark as watched'}
                  </ResponsiveMenuActionItem>
                </>
              )}
              {(canManageActivity || canScheduleAlert) && <ResponsiveMenuSeparator />}
              {canManageActivity && (
                <ResponsiveMenuActionItem onSelect={handleAutomaticSearch} disabled={!!actionLoading}>
                  <Search className="h-4 w-4" />
                  Automatic Search
                </ResponsiveMenuActionItem>
              )}
              {canScheduleAlert && (
                <ResponsiveMenuActionItem onSelect={() => setShowScheduleAlert(true)}>
                  <Bell className="h-4 w-4" />
                  Schedule alert…
                </ResponsiveMenuActionItem>
              )}
              {episode.hasFile && canDeleteSeries && (
                <>
                  <ResponsiveMenuSeparator />
                  <ResponsiveMenuActionItem
                    onSelect={() => setShowDeleteDrawer(true)}
                    destructive
                  >
                    <Trash2 className="h-4 w-4" />
                    Delete File
                  </ResponsiveMenuActionItem>
                </>
              )}
            </ResponsiveMenu>
          </div>
        }
      />

      {/* Episode still image */}
      {tmdbEpisode?.stillPath && (
        <QuickContextMenu label={`${episode.title || epCode} actions`} groups={episodeContextGroups}>
        <div className="relative w-full h-[220px] overflow-hidden bg-muted/40">
          <HeroImage
            src={toCachedImageSrc(tmdbEpisode.stillPath, 'tmdb', { width: 1280 }) || tmdbEpisode.stillPath}
            alt=""
            fill
            sizes="100vw"
            className="object-cover"
            priority
            unoptimized
          />
          <div className="absolute inset-0 bg-linear-to-t from-background/80 to-transparent" />
        </div>
        </QuickContextMenu>
      )}

      {/* Status badge + rating */}
      <QuickContextMenu label={`${episode.title || epCode} actions`} groups={episodeContextGroups}>
      <div className="flex items-center gap-2">
        {episode.hasFile ? (
          <Badge className="bg-green-600 hover:bg-green-600 text-foreground">DOWNLOADED</Badge>
        ) : episode.monitored && isEpisodeNotAired(episode) ? (
          // Not aired yet is not missing; its air date is in the line above.
          <Badge variant="secondary">NOT AIRED YET</Badge>
        ) : episode.monitored ? (
          <Badge variant="destructive">MISSING</Badge>
        ) : (
          <Badge variant="secondary">UNMONITORED</Badge>
        )}
        {epWatch?.played ? (
          <Badge className="gap-1 bg-(--hpr-amber)/20 text-(--hpr-amber)">
            <Check className="h-3 w-3" strokeWidth={3} />WATCHED
          </Badge>
        ) : epWatch && epWatch.playedPercentage > 0 ? (
          <Badge variant="secondary" className="text-(--hpr-amber)">{epWatch.playedPercentage}% WATCHED</Badge>
        ) : null}
        {tmdbEpisode && tmdbEpisode.voteAverage > 0 && (
          <span className="inline-flex items-center gap-1 text-sm">
            <Star className="h-3.5 w-3.5 fill-yellow-400 text-yellow-400" />
            <span className="font-medium">{tmdbEpisode.voteAverage.toFixed(1)}</span>
          </span>
        )}
      </div>
      </QuickContextMenu>

      {/* Episode code + runtime + air date line */}
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <span className="font-medium text-foreground">{epCode}</span>
        {(tmdbEpisode?.runtime || series.runtime > 0) && (
          <>
            <span className="text-muted-foreground/40">|</span>
            <span>{tmdbEpisode?.runtime || series.runtime} min</span>
          </>
        )}
        {(episode.airDateUtc || episode.airDate) && (
          <>
            <span className="text-muted-foreground/40">|</span>
            <span>
              {episode.airDateUtc
                ? `${formatDate(new Date(episode.airDateUtc))} at ${formatTime(new Date(episode.airDateUtc))}`
                : formatDate(new Date(episode.airDate))}
            </span>
          </>
        )}
      </div>

      {/* Metadata rows */}
      <div className="space-y-0 rounded-lg border overflow-hidden">
        {series.network && (
          <div className="flex justify-between items-center gap-4 px-4 py-2.5 border-b">
            <span className="shrink-0 text-xs text-muted-foreground uppercase tracking-wide">Network</span>
            <span className="min-w-0 text-right text-sm [overflow-wrap:anywhere]">{series.network}</span>
          </div>
        )}
        {series.genres && series.genres.length > 0 && (
          <div className="flex justify-between items-center gap-4 px-4 py-2.5 border-b">
            <span className="shrink-0 text-xs text-muted-foreground uppercase tracking-wide">Genre</span>
            <span className="min-w-0 text-right text-sm [overflow-wrap:anywhere] truncate max-w-[200px]">{series.genres.join(', ')}</span>
          </div>
        )}
        {mediaInfo?.videoCodec && (
          <div className="flex justify-between items-center gap-4 px-4 py-2.5 border-b">
            <span className="shrink-0 text-xs text-muted-foreground uppercase tracking-wide">Video</span>
            <span className="min-w-0 text-right text-sm [overflow-wrap:anywhere]">
              {mediaInfo.videoCodec}
              {mediaInfo.resolution ? ` ${mediaInfo.resolution}` : ''}
              {mediaInfo.videoDynamicRangeType ? ` ${mediaInfo.videoDynamicRangeType}` : ''}
            </span>
          </div>
        )}
        {mediaInfo?.audioCodec && (
          <div className="flex justify-between items-center gap-4 px-4 py-2.5 border-b">
            <span className="shrink-0 text-xs text-muted-foreground uppercase tracking-wide">Audio</span>
            <span className="min-w-0 text-right text-sm [overflow-wrap:anywhere]">
              {mediaInfo.audioCodec}
              {mediaInfo.audioChannels ? ` ${mediaInfo.audioChannels}ch` : ''}
              {mediaInfo.audioLanguages ? ` (${mediaInfo.audioLanguages})` : ''}
            </span>
          </div>
        )}
        {mediaInfo?.subtitles && (
          <div className="flex justify-between items-center gap-4 px-4 py-2.5">
            <span className="shrink-0 text-xs text-muted-foreground uppercase tracking-wide">Subtitles</span>
            <span className="min-w-0 text-right text-sm [overflow-wrap:anywhere] truncate max-w-[200px]">{mediaInfo.subtitles}</span>
          </div>
        )}
        {!mediaInfo && !series.network && (!series.genres || series.genres.length === 0) && (
          <div className="px-4 py-3 text-sm text-muted-foreground text-center">
            No metadata available
          </div>
        )}
      </div>

      {/* Overview */}
      {episode.overview && (
        <div>
          <p className="text-sm text-muted-foreground leading-relaxed">{episode.overview}</p>
        </div>
      )}

      {/* Pill buttons — searching/grabbing is an activity.manage action */}
      {canManageActivity && (
        <div className="flex gap-2">
          <Button
            variant="secondary"
            className="rounded-full flex-1"
            onClick={handleAutomaticSearch}
            disabled={!!actionLoading}
          >
            {actionLoading === 'search' ? (
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            ) : (
              <Search className="mr-2 h-4 w-4" />
            )}
            Automatic
          </Button>
          <Button
            variant="secondary"
            className="rounded-full flex-1"
            onClick={() => router.push(searchHref)}
          >
            <Search className="mr-2 h-4 w-4" />
            Interactive
          </Button>
        </div>
      )}

      {/* File section */}
      {episode.hasFile && episodeFile && (
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
              File
            </h3>
            <button
              onClick={() => setFileDrawerOpen(true)}
              type="button"
              aria-label="Open file details"
              aria-expanded={fileDrawerOpen}
              aria-controls="episode-file-details-drawer"
              className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-md hover:bg-muted transition-colors"
              title="File details"
            >
              <Info className="h-4 w-4 text-muted-foreground" />
            </button>
          </div>
          <div className="rounded-lg border overflow-hidden">
            <div className="px-4 py-2.5 border-b">
              <span className="shrink-0 text-xs text-muted-foreground uppercase tracking-wide">Filename</span>
              <p className="text-sm mt-0.5 break-all leading-tight">
                {episodeFile.relativePath || episodeFile.path}
              </p>
            </div>
            <div className="flex justify-between items-center gap-4 px-4 py-2.5 border-b">
              <span className="shrink-0 text-xs text-muted-foreground uppercase tracking-wide">Quality</span>
              <span className="min-w-0 text-right text-sm [overflow-wrap:anywhere]">{episodeFile.quality?.quality?.name || 'Unknown'}</span>
            </div>
            {/* What the file is measured against: why it is "cutoff unmet" or keeps upgrading. */}
            <div className="flex justify-between items-center gap-4 px-4 py-2.5 border-b">
              <span className="shrink-0 text-xs text-muted-foreground uppercase tracking-wide">Quality Profile</span>
              <QualityProfileValue
                name={qualityProfileName || 'Unknown'}
                onOpen={() => setShowQualityProfile(true)}
              />
            </div>
            {(episodeFile.customFormats?.some((cf) => cf.name) || (episodeFile.customFormatScore ?? 0) !== 0) && (
              <div className="flex justify-between items-center gap-4 px-4 py-2.5 border-b">
                <span className="shrink-0 text-xs text-muted-foreground uppercase tracking-wide">Custom Formats</span>
                <CustomFormatChips
                  score={episodeFile.customFormatScore}
                  formats={episodeFile.customFormats}
                  className="min-w-0 justify-end"
                />
              </div>
            )}
            {episodeFile.languages && episodeFile.languages.length > 0 && (
              <div className="flex justify-between items-center gap-4 px-4 py-2.5 border-b">
                <span className="shrink-0 text-xs text-muted-foreground uppercase tracking-wide">Language</span>
                <span className="min-w-0 text-right text-sm [overflow-wrap:anywhere]">
                  {episodeFile.languages.map((l) => l.name).join(', ')}
                </span>
              </div>
            )}
            {!episodeFile.languages && episodeFile.language && (
              <div className="flex justify-between items-center gap-4 px-4 py-2.5 border-b">
                <span className="shrink-0 text-xs text-muted-foreground uppercase tracking-wide">Language</span>
                <span className="min-w-0 text-right text-sm [overflow-wrap:anywhere]">{episodeFile.language.name}</span>
              </div>
            )}
            <div className="flex justify-between items-center gap-4 px-4 py-2.5">
              <span className="shrink-0 text-xs text-muted-foreground uppercase tracking-wide">Size</span>
              <span className="min-w-0 text-right text-sm [overflow-wrap:anywhere]">{formatBytes(episodeFile.size)}</span>
            </div>
          </div>
        </div>
      )}

      {/* History section */}
      <div className="space-y-2">
        <h3 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
          History
        </h3>
        {historyLoading ? (
          <PageSpinner />
        ) : history.length === 0 ? (
          <div className="rounded-lg border px-4 py-6 text-center text-sm text-muted-foreground">
            No history available
          </div>
        ) : (
          <div className="rounded-lg border overflow-hidden divide-y">
            {history.map((item) => (
              <button
                key={item.id}
                onClick={() => setSelectedHistoryItem(item)}
                className="w-full text-left px-4 py-3 active:bg-muted/50 transition-colors"
              >
                <div className="flex items-center justify-between gap-2">
                  <Badge variant={eventTypeBadgeVariant(item.eventType)} className="text-[10px]">
                    {eventTypeLabel(item.eventType)}
                  </Badge>
                  <span className="text-xs text-muted-foreground">
                    {formatDistanceToNow(new Date(item.date), { addSuffix: true })}
                  </span>
                </div>
                <p className="text-xs text-muted-foreground mt-1 truncate">
                  {item.sourceTitle}
                </p>
              </button>
            ))}
          </div>
        )}
      </div>

      {canScheduleAlert && (
        <ScheduledAlertDialog
          open={showScheduleAlert}
          onOpenChange={setShowScheduleAlert}
          draft={{
            source: 'SONARR',
            externalId: String(series.id),
            mediaType: 'series',
            title: series.title,
            subtitle: `${epCode} - ${episode.title || 'TBA'}`,
            posterUrl:
              series.images?.find((i) => i.coverType === 'poster')?.remoteUrl ??
              series.images?.find((i) => i.coverType === 'poster')?.url ??
              null,
            overview: series.overview ?? null,
            instanceId: instance ?? null,
            href: `/series/${series.id}/season/${seasonNumber}/episode/${episode.id}${instance ? `?instance=${instance}` : ''}`,
            releaseDate: episode.airDateUtc ?? null,
            seasonNumber,
            episodeId: episode.id,
          }}
        />
      )}

      {/* History Detail Drawer */}
      <Drawer open={!!selectedHistoryItem} onOpenChange={(v) => { if (!v) setSelectedHistoryItem(null); }}>
        <DrawerContent size="content">
          <DrawerHeader>
            <DrawerTitle>{selectedHistoryItem ? eventTypeLabel(selectedHistoryItem.eventType) : ''}</DrawerTitle>
            <DrawerDescription>
              {selectedHistoryItem?.date
                ? formatDateTime(new Date(selectedHistoryItem.date))
                : ''}
            </DrawerDescription>
          </DrawerHeader>
          {selectedHistoryItem && (
            <div className="px-4 pb-4 space-y-0 overflow-y-auto flex-1 min-h-0">
              <div className="rounded-lg border overflow-hidden divide-y">
                <div className="px-4 py-2.5">
                  <span className="shrink-0 text-xs text-muted-foreground uppercase tracking-wide">Release Title</span>
                  <p className="text-sm mt-0.5 leading-tight [overflow-wrap:anywhere]">
                    {selectedHistoryItem.sourceTitle}
                  </p>
                </div>
                <div className="flex justify-between items-center gap-4 px-4 py-2.5">
                  <span className="shrink-0 text-xs text-muted-foreground uppercase tracking-wide">Date</span>
                  <span className="min-w-0 text-right text-sm [overflow-wrap:anywhere]">
                    {formatDateTime(new Date(selectedHistoryItem.date))}
                  </span>
                </div>
                <div className="flex justify-between items-center gap-4 px-4 py-2.5">
                  <span className="shrink-0 text-xs text-muted-foreground uppercase tracking-wide">Quality</span>
                  <span className="min-w-0 text-right text-sm [overflow-wrap:anywhere]">
                    {selectedHistoryItem.quality?.quality?.name || 'Unknown'}
                  </span>
                </div>
                {selectedHistoryItem.data?.indexer && (
                  <div className="flex justify-between items-center gap-4 px-4 py-2.5">
                    <span className="shrink-0 text-xs text-muted-foreground uppercase tracking-wide">Indexer</span>
                    <span className="min-w-0 text-right text-sm [overflow-wrap:anywhere]">{selectedHistoryItem.data.indexer}</span>
                  </div>
                )}
                {selectedHistoryItem.data?.downloadClient && (
                  <div className="flex justify-between items-center gap-4 px-4 py-2.5">
                    <span className="shrink-0 text-xs text-muted-foreground uppercase tracking-wide">Download Client</span>
                    <span className="min-w-0 text-right text-sm [overflow-wrap:anywhere]">{selectedHistoryItem.data.downloadClient}</span>
                  </div>
                )}
                {selectedHistoryItem.data?.releaseGroup && (
                  <div className="flex justify-between items-center gap-4 px-4 py-2.5">
                    <span className="shrink-0 text-xs text-muted-foreground uppercase tracking-wide">Release Group</span>
                    <span className="min-w-0 text-right text-sm [overflow-wrap:anywhere]">{selectedHistoryItem.data.releaseGroup}</span>
                  </div>
                )}
                {selectedHistoryItem.data?.nzbInfoUrl && (
                  <div className="flex justify-between items-center gap-4 px-4 py-2.5">
                    <span className="shrink-0 text-xs text-muted-foreground uppercase tracking-wide">Source</span>
                    <a
                      href={selectedHistoryItem.data.nzbInfoUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-sm text-primary flex items-center gap-1"
                    >
                      View <ExternalLink className="h-3 w-3" />
                    </a>
                  </div>
                )}
                {selectedHistoryItem.data?.size && (
                  <div className="flex justify-between items-center gap-4 px-4 py-2.5">
                    <span className="shrink-0 text-xs text-muted-foreground uppercase tracking-wide">Size</span>
                    <span className="min-w-0 text-right text-sm [overflow-wrap:anywhere]">{formatBytes(Number(selectedHistoryItem.data.size))}</span>
                  </div>
                )}
                {selectedHistoryItem.data?.indexerFlags && selectedHistoryItem.data.indexerFlags !== '0' && (
                  <div className="flex justify-between items-center gap-4 px-4 py-2.5">
                    <span className="shrink-0 text-xs text-muted-foreground uppercase tracking-wide">Flags</span>
                    <span className="min-w-0 text-right text-sm [overflow-wrap:anywhere]">{selectedHistoryItem.data.indexerFlags}</span>
                  </div>
                )}
                {selectedHistoryItem.data?.protocol && (
                  <div className="flex justify-between items-center gap-4 px-4 py-2.5">
                    <span className="shrink-0 text-xs text-muted-foreground uppercase tracking-wide">Protocol</span>
                    <span className="min-w-0 text-right text-sm [overflow-wrap:anywhere]">{formatDownloadProtocol(selectedHistoryItem.data.protocol)}</span>
                  </div>
                )}
                {selectedHistoryItem.data?.message && (
                  <div className="px-4 py-2.5">
                    <span className="shrink-0 text-xs text-muted-foreground uppercase tracking-wide">Message</span>
                    <p className="text-sm mt-0.5 text-muted-foreground">{selectedHistoryItem.data.message}</p>
                  </div>
                )}
              </div>
              <div className="pt-4">
                <DrawerClose asChild>
                  <Button variant="ghost" className="w-full">
                    Close
                  </Button>
                </DrawerClose>
              </div>
            </div>
          )}
        </DrawerContent>
      </Drawer>

      {/* File Detail Drawer */}
      <Drawer open={fileDrawerOpen} onOpenChange={setFileDrawerOpen}>
        <DrawerContent id="episode-file-details-drawer">
          <DrawerHeader>
            <DrawerTitle>Information</DrawerTitle>
            <DrawerDescription className="break-all">
              {episodeFile?.relativePath || episode.title || 'TBA'}
            </DrawerDescription>
          </DrawerHeader>
          {episodeFile && (() => {
            const { infoRows, vidRows, audRows } = buildEpisodeDrawerData(episodeFile);

            return (
              <div className="px-4 pb-4 space-y-4 overflow-y-auto flex-1 min-h-0">
                {infoRows.length > 0 && (
                  <div className="space-y-2">
                    <h3 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">Information</h3>
                    <DetailRows rows={infoRows} />
                  </div>
                )}
                {vidRows.length > 0 && (
                  <div className="space-y-2">
                    <h3 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">Video</h3>
                    <DetailRows rows={vidRows} />
                  </div>
                )}
                {audRows.length > 0 && (
                  <div className="space-y-2">
                    <h3 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">Audio</h3>
                    <DetailRows rows={audRows} />
                  </div>
                )}
                <div className="pt-1">
                  <DrawerClose asChild>
                    <Button variant="ghost" className="w-full">Close</Button>
                  </DrawerClose>
                </div>
              </div>
            );
          })()}
        </DrawerContent>
      </Drawer>

      {/* Delete File Confirmation Drawer */}
      <Drawer open={showDeleteDrawer} onOpenChange={setShowDeleteDrawer}>
        <DrawerContent size="content">
          <DrawerHeader>
            <DrawerTitle>Delete Episode File?</DrawerTitle>
            <DrawerDescription>
              This will delete the episode file. Are you sure you want to continue?
            </DrawerDescription>
          </DrawerHeader>
          <div className="p-4 flex flex-col gap-2">
            <Button
              variant="destructive"
              onClick={handleDeleteFile}
              disabled={deleting}
              className="w-full"
            >
              {deleting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Delete File
            </Button>
            <DrawerClose asChild>
              <Button variant="ghost" className="w-full">
                Cancel
              </Button>
            </DrawerClose>
          </div>
        </DrawerContent>
      </Drawer>

      <QualityProfileSheet
        service="sonarr"
        instanceId={instance}
        profileId={series.qualityProfileId}
        profileName={qualityProfileName}
        open={showQualityProfile}
        onOpenChange={setShowQualityProfile}
      />
    </div>
  );
}
