'use client';

import { useEffect, useState } from 'react';
import { FadeInImage } from '@/components/media/fade-in-image';
import { useParams, useSearchParams } from 'next/navigation';
import { goBackOr, useAppRouter as useRouter } from '@/components/layout/navigation-provider';
import Link from '@/components/ui/app-link';
import { PageHeader } from '@/components/layout/page-header';
import { NotFoundState } from '@/components/ui/not-found-state';
import {
  Drawer, DrawerContent, DrawerHeader, DrawerTitle, DrawerDescription, DrawerClose,
} from '@/components/ui/drawer';
import {
  ResponsiveMenu,
  ResponsiveMenuActionItem,
  ResponsiveMenuSeparator,
} from '@/components/ui/responsive-menu';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { PageSpinner } from '@/components/ui/page-spinner';
import { ScheduledAlertDialog } from '@/components/scheduled-alerts/scheduled-alert-dialog';
import {
  Bell, Eye, EyeOff, MoreHorizontal, Search, RefreshCw, Trash2, Loader2, Star,
} from 'lucide-react';
import { toast } from 'sonner';
import { formatDate, formatTime } from '@/lib/date-format';
import type { SonarrSeries, SonarrEpisode, DiscoverSeasonDetailResponse } from '@/types';
import { toCachedImageSrc } from '@/lib/image';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { queryKeys } from '@/lib/query-keys';
import { usePinInstance } from '@/lib/hooks/use-pin-instance';
import { invalidateSeries } from '@/lib/query-invalidation';
import { arrMutationFetch, ensureArray, jsonFetcher } from '@/lib/query-fetch';
import { handleAuthError } from '@/lib/query-client';
import { patchEpisodesInCache, tvSeasonKey } from '@/lib/series-query-cache';
import { pollCommand } from '@/lib/arr-command';
import { arrInteractiveSearchHref } from '@/lib/arr-edit-href';
import { useCan } from '@/components/permission-provider';
import { QuickContextMenu, type ContextActionGroup } from '@/components/ui/quick-context-menu';
import { useSeriesEpisodeWatch } from '@/components/jellyfin/use-series-episode-watch';
import { EpisodeWatchIndicator } from '@/components/jellyfin/watch-status-indicator';
import { episodeKey } from '@/types/watch-status';
import { isEpisodeNotAired } from '@/lib/release-state';

function formatBytes(bytes: number) {
  if (!bytes) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
}


export default function SeasonDetailPage() {
  const { id, seasonNumber: seasonNumberParam } = useParams();
  const router = useRouter();
  const seriesId = Number(id);
  const seasonNumber = Number(seasonNumberParam);
  const instance = useSearchParams().get('instance') ?? undefined;
  const queryClient = useQueryClient();

  const [actionLoading, setActionLoading] = useState('');
  const [showDeleteDrawer, setShowDeleteDrawer] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [searchingEpisodeIds, setSearchingEpisodeIds] = useState<ReadonlySet<number>>(new Set());
  const [showScheduleAlert, setShowScheduleAlert] = useState(false);

  const canEditMonitoring = useCan('series.editMonitoring');
  const canDeleteSeries = useCan('series.delete');
  const canManageActivity = useCan('activity.manage');
  const canScheduleAlert = useCan('scheduledAlerts.edit');

  // Series + episodes share queryKeys.detail / .episodes with the series-detail
  // and episode pages, so a monitor change on any of them reflects here.
  const seriesQuery = useQuery({
    queryKey: queryKeys.detail('sonarr', seriesId, instance),
    queryFn: jsonFetcher<SonarrSeries | null>(`/api/sonarr/${seriesId}`, instance),
    enabled: Number.isFinite(seriesId) && Number.isFinite(seasonNumber),
  });
  const series = seriesQuery.data ?? null;
  usePinInstance(instance, series?.instanceId);
  const allEpisodesQuery = useQuery({
    queryKey: queryKeys.episodes(seriesId, instance),
    queryFn: jsonFetcher<SonarrEpisode[]>(`/api/sonarr/${seriesId}/episodes`, instance),
    enabled: Number.isFinite(seriesId) && Number.isFinite(seasonNumber),
    select: ensureArray,
  });
  const episodes = (allEpisodesQuery.data ?? [])
    .filter((e) => e.seasonNumber === seasonNumber)
    .sort((a, b) => a.episodeNumber - b.episodeNumber);
  const loading = seriesQuery.isLoading || allEpisodesQuery.isLoading;
  const refreshing = seriesQuery.isFetching || allEpisodesQuery.isFetching;

  // TMDB season data for episode images/ratings (skip for anime). Shares
  // tvSeasonKey with the series-detail expanded list + episode page.
  const tmdbSeasonQuery = useQuery({
    queryKey: tvSeasonKey(series?.tmdbId ?? 0, seasonNumber),
    queryFn: jsonFetcher<DiscoverSeasonDetailResponse>(`/api/discover/tv/${series?.tmdbId}/season/${seasonNumber}`),
    enabled: !!series?.tmdbId && series.seriesType !== 'anime',
    staleTime: 30 * 60_000,
  });
  const tmdbSeason = tmdbSeasonQuery.data ?? null;
  const { episodes: episodeWatch } = useSeriesEpisodeWatch({ tvdbId: series?.tvdbId, tmdbId: series?.tmdbId, imdbId: series?.imdbId });

  useEffect(() => {
    if (seriesQuery.isError || allEpisodesQuery.isError) toast.error('Failed to load season data');
  }, [seriesQuery.isError, allEpisodesQuery.isError]);

  const seasonData = series?.seasons.find((s) => s.seasonNumber === seasonNumber);
  const isSeasonMonitored = seasonData?.monitored ?? true;
  const totalSize = seasonData?.statistics?.sizeOnDisk || 0;

  async function handleRefresh() {
    if (!series) return;
    setActionLoading('refresh');
    try {
      const res = await arrMutationFetch(instance, '/api/sonarr/command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'RefreshSeries', seriesId: series.id }),
      });
      if (!res.ok) throw new Error('Refresh failed');
      const command = await res.json() as { id?: number };
      toast.success('Refresh started');
      const status = command.id ? await pollCommand('sonarr', command.id, instance) : 'completed';
      invalidateSeries(queryClient);
      await Promise.all([seriesQuery.refetch(), allEpisodesQuery.refetch()]);
      if (status === 'completed') toast.success('Refresh complete');
      else if (status === 'timeout') toast.warning('Refresh still running');
      else toast.error('Refresh failed');
    } catch (e) {
      handleAuthError(e);
      toast.error('Refresh failed');
    } finally {
      setActionLoading('');
    }
  }

  async function handleAutomaticSearch() {
    if (!series) return;
    setActionLoading('search');
    try {
      const res = await arrMutationFetch(instance, '/api/sonarr/command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'SeasonSearch', seriesId: series.id, seasonNumber }),
      });
      if (!res.ok) throw new Error(`SeasonSearch → ${res.status}`);
      toast.success(`Season ${seasonNumber} search started`);
    } catch (e) {
      handleAuthError(e);
      toast.error('Search failed');
    } finally {
      setActionLoading('');
    }
  }

  async function handleEpisodeAutomaticSearch(ep: SonarrEpisode) {
    if (searchingEpisodeIds.has(ep.id)) return;
    setSearchingEpisodeIds((prev) => new Set(prev).add(ep.id));
    try {
      const res = await arrMutationFetch(instance, '/api/sonarr/command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'EpisodeSearch', episodeIds: [ep.id] }),
      });
      if (!res.ok) throw new Error(`EpisodeSearch → ${res.status}`);
      toast.success(`Episode ${ep.episodeNumber} search started`);
    } catch (e) {
      handleAuthError(e);
      toast.error(`Episode ${ep.episodeNumber} search failed`);
    } finally {
      setSearchingEpisodeIds((prev) => {
        const next = new Set(prev);
        next.delete(ep.id);
        return next;
      });
    }
  }

  async function handleToggleSeasonMonitor() {
    if (!series) return;
    setActionLoading('monitor');
    try {
      const updatedSeries = {
        ...series,
        seasons: series.seasons.map((s) =>
          s.seasonNumber === seasonNumber ? { ...s, monitored: !isSeasonMonitored } : s
        ),
      };
      const res = await arrMutationFetch(instance, `/api/sonarr/${series.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(updatedSeries),
      });
      if (res.ok) {
        const updated: SonarrSeries = await res.json();
        // Shared series key → reflects on the series-detail + episode views.
        queryClient.setQueryData(queryKeys.detail('sonarr', seriesId, instance), updated);
        toast.success(isSeasonMonitored ? 'Season unmonitored' : 'Season monitored');
      } else toast.error('Failed to update season');
    } catch (e) {
      handleAuthError(e);
      toast.error('Failed to update season');
    } finally {
      setActionLoading('');
    }
  }

  async function handleToggleEpisodeMonitor(episodeId: number, monitored: boolean) {
    try {
      const res = await arrMutationFetch(instance, '/api/sonarr/episode/monitor', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ episodeIds: [episodeId], monitored }),
      });
      if (res.ok) {
        patchEpisodesInCache(queryClient, seriesId, instance, [
          { episodeId, updater: (episode) => ({ ...episode, monitored }) },
        ]);
      } else toast.error('Failed to update');
    } catch (e) {
      handleAuthError(e);
      toast.error('Failed to update');
    }
  }

  async function handleDeleteSeason() {
    if (!series) return;
    setDeleting(true);
    try {
      // Unmonitor all episodes in this season
      const episodeIds = episodes.map((e) => e.id);
      if (episodeIds.length > 0) {
        const unmonitorEpisodesRes = await arrMutationFetch(instance, '/api/sonarr/episode/monitor', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ episodeIds, monitored: false }),
        });
        if (!unmonitorEpisodesRes.ok) {
          toast.error('Failed to unmonitor season');
          return;
        }
      }
      // Unmonitor the season
      const updatedSeries = {
        ...series,
        seasons: series.seasons.map((s) =>
          s.seasonNumber === seasonNumber ? { ...s, monitored: false } : s
        ),
      };
      const updateSeasonRes = await arrMutationFetch(instance, `/api/sonarr/${series.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(updatedSeries),
      });
      patchEpisodesInCache(
        queryClient,
        seriesId,
        instance,
        episodes.map((episode) => ({
          episodeId: episode.id,
          updater: (existing) => ({ ...existing, monitored: false }),
        })),
      );
      if (!updateSeasonRes.ok) {
        // Sonarr still monitors the season, so new episodes would be monitored too.
        toast.error('Its episodes are unmonitored, but the season still is not. Try again.');
        return;
      }
      const updated: SonarrSeries = await updateSeasonRes.json();
      queryClient.setQueryData(queryKeys.detail('sonarr', seriesId, instance), updated);
      toast.success('Season unmonitored');
      setShowDeleteDrawer(false);
      goBackOr(router, `/series/${seriesId}${instance ? `?instance=${instance}` : ''}`);
    } catch (e) {
      handleAuthError(e);
      toast.error('Failed to unmonitor season');
    } finally {
      setDeleting(false);
    }
  }

  if (loading && !series) {
    return <><PageHeader title="Season" /><PageSpinner /></>;
  }

  if (!series) {
    return <><PageHeader title="Season" /><NotFoundState message="Series not found" /></>;
  }

  const seasonTitle = seasonNumber === 0 ? 'Specials' : `Season ${seasonNumber}`;
  const seasonSearchHref = arrInteractiveSearchHref(
    { kind: 'season', seriesId: series.id, seasonNumber },
    `${series.title} - ${seasonTitle}`,
    instance,
  );
  const episodeSearchHref = (ep: SonarrEpisode) => arrInteractiveSearchHref(
    { kind: 'episode', seriesId: series.id, seasonNumber, episodeId: ep.id },
    `${series.title} - ${seasonTitle} - ${ep.title || `Episode ${ep.episodeNumber}`}`,
    instance,
  );
  const fileCount = episodes.filter((e) => e.hasFile).length;
  // Sonarr marks the finales it knows. Without a mark the last episode counts as one only
  // when the season is over: a running season may still get more.
  const seasonOver = series.status === 'ended' || series.seasons.some((season) => season.seasonNumber > seasonNumber);
  const assumedFinale = seasonOver && episodes.length > 1 && !episodes.some((ep) => ep.finaleType && ep.finaleType !== 'midseason')
    ? episodes.find((ep) => ep.episodeNumber === episodes.length)
    : undefined;
  const seasonContextGroups: ContextActionGroup[] = [
    {
      id: 'activity',
      actions: [
        ...(canEditMonitoring ? [{ id: 'monitor', label: isSeasonMonitored ? 'Unmonitor season' : 'Monitor season', icon: isSeasonMonitored ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />, onSelect: () => { void handleToggleSeasonMonitor(); }, disabled: actionLoading === 'monitor' }] : []),
        ...(canManageActivity ? [
          { id: 'refresh', label: 'Refresh', icon: <RefreshCw className="h-4 w-4" />, onSelect: () => { void handleRefresh(); }, disabled: !!actionLoading },
          { id: 'search', label: 'Automatic Search', icon: <Search className="h-4 w-4" />, onSelect: () => { void handleAutomaticSearch(); }, disabled: !!actionLoading },
          { id: 'interactive', label: 'Interactive Search', icon: <Search className="h-4 w-4" />, onSelect: () => router.push(seasonSearchHref) },
        ] : []),
      ],
    },
    {
      id: 'manage',
      actions: [
        ...(canScheduleAlert ? [{ id: 'schedule', label: 'Schedule alert…', icon: <Bell className="h-4 w-4" />, onSelect: () => setShowScheduleAlert(true) }] : []),
        ...(canDeleteSeries ? [{ id: 'unmonitor', label: 'Unmonitor Season…', icon: <Trash2 className="h-4 w-4" />, onSelect: () => setShowDeleteDrawer(true), destructive: true }] : []),
      ],
    },
  ];

  return (
    <div className="space-y-4 animate-content-in">
      <PageHeader
        subtitle={<Link href={`/series/${seriesId}${instance ? `?instance=${instance}` : ''}`} className="hover:underline">{series.title}</Link>}
        title={seasonTitle}
        backHref={`/series/${seriesId}${instance ? `?instance=${instance}` : ''}`}
        rightContent={
          <div className="flex items-center gap-1">
            {refreshing && !loading && (
              <RefreshCw className="h-4 w-4 animate-spin text-muted-foreground mr-1" />
            )}
            {/* Monitor toggle */}
            {canEditMonitoring && (
              <button
                onClick={handleToggleSeasonMonitor}
                disabled={actionLoading === 'monitor'}
                className="min-w-[44px] min-h-[44px] flex items-center justify-center text-primary"
                aria-label="Monitored"
                aria-pressed={isSeasonMonitored}
                title={isSeasonMonitored ? 'Monitored' : 'Not monitored'}
              >
                {actionLoading === 'monitor' ? (
                  <Loader2 className="h-5 w-5 animate-spin" />
                ) : isSeasonMonitored ? (
                  <Eye className="h-5 w-5" />
                ) : (
                  <EyeOff className="h-5 w-5 text-muted-foreground" />
                )}
              </button>
            )}

            {/* 3-dot menu, for those who can do something in it */}
            {(canManageActivity || canScheduleAlert || canDeleteSeries) && <ResponsiveMenu
              title="More actions"
              actions
              align="end"
              trigger={(
                <button className="min-w-[44px] min-h-[44px] flex items-center justify-center text-primary" aria-label="More actions">
                  <MoreHorizontal className="h-5 w-5" />
                </button>
              )}
            >
              {canManageActivity && (
                <ResponsiveMenuActionItem onSelect={handleRefresh} disabled={!!actionLoading}>
                  <RefreshCw className="h-4 w-4" />
                  Refresh
                </ResponsiveMenuActionItem>
              )}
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
              {canDeleteSeries && (
                <>
                  {(canManageActivity || canScheduleAlert) && <ResponsiveMenuSeparator />}
                  <ResponsiveMenuActionItem
                    onSelect={() => setShowDeleteDrawer(true)}
                    destructive
                  >
                    <Trash2 className="h-4 w-4" />
                    Unmonitor Season
                  </ResponsiveMenuActionItem>
                </>
              )}
            </ResponsiveMenu>}
          </div>
        }
      />

      {/* Metadata line */}
      <QuickContextMenu label={`${seasonTitle} actions`} groups={seasonContextGroups}>
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <span>{series.year}</span>
        <span className="text-muted-foreground/40">|</span>
        {series.runtime > 0 && (
          <>
            <span>{series.runtime} min</span>
            <span className="text-muted-foreground/40">|</span>
          </>
        )}
        <span>{formatBytes(totalSize)}</span>
        <span className="text-muted-foreground/40">|</span>
        <span>{fileCount}/{episodes.length} episodes</span>
      </div>
      </QuickContextMenu>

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
            onClick={() => router.push(seasonSearchHref)}
          >
            <Search className="mr-2 h-4 w-4" />
            Interactive
          </Button>
        </div>
      )}

      {/* Episode list */}
      <div className="space-y-0.5">
        {episodes.map((ep) => {
          const isFinale = seasonNumber !== 0 && (!!ep.finaleType || ep === assumedFinale);
          const isPremiere = ep.episodeNumber === 1;
          const tmdbEp = tmdbSeason?.episodes.find((e) => e.episodeNumber === ep.episodeNumber);

          const episodeHref = `/series/${id}/season/${seasonNumber}/episode/${ep.id}${instance ? `?instance=${instance}` : ''}`;
          const episodeActions = [
            { id: 'open', label: 'Open episode', href: episodeHref },
            ...(canEditMonitoring ? [{ id: 'monitor', label: ep.monitored ? 'Unmonitor episode' : 'Monitor episode', icon: ep.monitored ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />, onSelect: () => { void handleToggleEpisodeMonitor(ep.id, !ep.monitored); } }] : []),
            ...(canManageActivity ? [{
              id: 'interactive',
              label: 'Interactive search…',
              icon: <Search className="h-4 w-4" />,
              onSelect: () => router.push(episodeSearchHref(ep)),
            }] : []),
          ];

          return (
            // The link's ::after covers the whole row so it stays one tap (and long-press)
            // target, while the bookmark and search buttons sit beside the link rather than
            // inside it. The quick-actions menu wraps only the link: it ignores gestures that
            // start on a nested link or button.
            <div key={ep.id} className="page-bleed relative flex flex-wrap gap-x-3 gap-y-2 py-3 active:bg-muted/50 transition-colors">
            <QuickContextMenu label={`${ep.title || `Episode ${ep.episodeNumber}`} actions`} actions={episodeActions}>
            <Link
              href={episodeHref}
              className="flex flex-1 min-w-0 gap-3 after:absolute after:inset-0"
            >
              {/* Episode still image or number fallback (skip for anime) */}
              {series?.seriesType !== 'anime' && (
                tmdbEp?.stillPath ? (
                  <div className="relative w-[100px] h-[56px] rounded-lg overflow-hidden shrink-0 bg-muted">
                    <FadeInImage
                      src={toCachedImageSrc(tmdbEp.stillPath, 'tmdb') || tmdbEp.stillPath}
                      alt=""
                      fill
                      sizes="100px"
                      className="object-cover"
                      unoptimized
                    />
                  </div>
                ) : (
                  <div className="w-[100px] h-[56px] rounded-lg bg-muted flex items-center justify-center shrink-0">
                    <span className="text-lg font-bold text-muted-foreground">{ep.episodeNumber}</span>
                  </div>
                )
              )}

              {/* Episode info */}
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium">
                    {ep.episodeNumber || 'TBA'}
                  </span>
                  <span className="text-sm font-medium">
                    {ep.title || 'TBA'}
                  </span>
                  {isPremiere && (
                    <Badge variant="secondary" className="text-[10px] shrink-0">
                      Premiere
                    </Badge>
                  )}
                  {isFinale && (
                    <Badge variant="secondary" className="text-[10px] shrink-0">
                      {ep.finaleType === 'midseason' ? 'Midseason Finale' : 'Finale'}
                    </Badge>
                  )}
                </div>
                <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
                  {ep.hasFile ? (
                    <Badge
                      variant="default"
                      className="text-[10px] bg-green-600 hover:bg-green-600"
                    >
                      DOWNLOADED
                    </Badge>
                  ) : ep.monitored && isEpisodeNotAired(ep) ? (
                    // Not aired yet is not missing; its air date follows.
                    <Badge variant="secondary" className="text-[10px]">
                      NOT AIRED YET
                    </Badge>
                  ) : ep.monitored ? (
                    <Badge variant="destructive" className="text-[10px]">
                      MISSING
                    </Badge>
                  ) : null}
                  <EpisodeWatchIndicator status={episodeWatch[episodeKey(seasonNumber, ep.episodeNumber)]} />
                  {(ep.airDateUtc || ep.airDate) && (
                    <span className="text-xs text-muted-foreground">
                      {ep.airDateUtc
                        ? `${formatDate(new Date(ep.airDateUtc))} at ${formatTime(new Date(ep.airDateUtc))}`
                        : formatDate(new Date(ep.airDate))}
                    </span>
                  )}
                  {tmdbEp && tmdbEp.runtime && (
                    <span className="text-xs text-muted-foreground">{tmdbEp.runtime}m</span>
                  )}
                  {tmdbEp && tmdbEp.voteAverage > 0 && (
                    <span className="inline-flex items-center gap-0.5 text-xs text-muted-foreground">
                      <Star className="h-2.5 w-2.5 fill-yellow-400 text-yellow-400" />
                      {tmdbEp.voteAverage.toFixed(1)}
                    </span>
                  )}
                </div>
                {tmdbEp?.overview && (
                  <p className="text-xs text-muted-foreground line-clamp-2 mt-1">{tmdbEp.overview}</p>
                )}
              </div>
            </Link>
            </QuickContextMenu>

              {/* Monitor toggle */}
              {canEditMonitoring && (
                <button
                  aria-label={`${ep.monitored ? 'Unmonitor' : 'Monitor'} episode: ${ep.title || `Episode ${ep.episodeNumber}`}`}
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    handleToggleEpisodeMonitor(ep.id, !ep.monitored);
                  }}
                  className="relative touch-target min-w-[36px] min-h-[36px] flex items-center justify-center shrink-0 self-center"
                >
                  {ep.monitored ? (
                    <Eye className="h-4 w-4 text-primary" />
                  ) : (
                    <EyeOff className="h-4 w-4 text-muted-foreground" />
                  )}
                </button>
              )}
              {/* Per-episode search — same activity.manage gate as the season buttons. Its own
                  full-width line so both fit side by side on a phone. Only the buttons sit above
                  the link's ::after, so the rest of the line still opens the episode; a disabled
                  Automatic keeps its pointer events so a tap can't fall through to the link. */}
              {canManageActivity && (
                <div className="basis-full flex flex-wrap gap-1.5">
                  <Button
                    variant="secondary"
                    size="xs"
                    className="relative rounded-full has-[>svg]:px-2.5 disabled:pointer-events-auto"
                    aria-label={`Automatic search: ${ep.title || `Episode ${ep.episodeNumber}`}`}
                    disabled={searchingEpisodeIds.has(ep.id)}
                    onClick={() => { void handleEpisodeAutomaticSearch(ep); }}
                  >
                    {searchingEpisodeIds.has(ep.id) ? <Loader2 className="animate-spin" /> : <Search />}
                    Automatic
                  </Button>
                  <Button
                    variant="secondary"
                    size="xs"
                    className="relative rounded-full has-[>svg]:px-2.5"
                    aria-label={`Interactive search: ${ep.title || `Episode ${ep.episodeNumber}`}`}
                    onClick={() => router.push(episodeSearchHref(ep))}
                  >
                    <Search />
                    Interactive
                  </Button>
                </div>
              )}
            </div>
          );
        })}

        {episodes.length === 0 && (
          <div className="text-center py-12 text-muted-foreground text-sm">
            No episodes found for this season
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
            subtitle: seasonTitle,
            posterUrl:
              series.images?.find((i) => i.coverType === 'poster')?.remoteUrl ??
              series.images?.find((i) => i.coverType === 'poster')?.url ??
              null,
            overview: series.overview ?? null,
            instanceId: instance ?? null,
            href: `/series/${series.id}/season/${seasonNumber}${instance ? `?instance=${instance}` : ''}`,
            releaseDate: episodes[0]?.airDateUtc ?? null,
            seasonNumber,
          }}
        />
      )}

      {/* Delete/Unmonitor Confirmation Drawer */}
      <Drawer open={showDeleteDrawer} onOpenChange={setShowDeleteDrawer}>
        <DrawerContent size="content">
          <DrawerHeader>
            <DrawerTitle>Unmonitor {seasonTitle}?</DrawerTitle>
            <DrawerDescription>
              This will unmonitor all episodes in {seasonTitle} of {series.title}.
              Episode files will not be deleted.
            </DrawerDescription>
          </DrawerHeader>
          <div className="p-4 flex flex-col gap-2">
            <Button
              variant="destructive"
              onClick={handleDeleteSeason}
              disabled={deleting}
              className="w-full"
            >
              {deleting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Unmonitor Season
            </Button>
            <DrawerClose asChild>
              <Button variant="ghost" className="w-full">
                Cancel
              </Button>
            </DrawerClose>
          </div>
        </DrawerContent>
      </Drawer>
    </div>
  );
}
