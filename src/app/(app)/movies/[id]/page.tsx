'use client';

import { useMemo, useRef, useState } from 'react';
import { ApiError, arrMutationFetch, jsonFetcher } from '@/lib/query-fetch';
import { handleAuthError } from '@/lib/query-client';
import { HeroImage } from '@/components/media/hero-image';
import { FadeInImage } from '@/components/media/fade-in-image';
import { useParams, useSearchParams } from 'next/navigation';
import { useAppRouter as useRouter } from '@/components/layout/navigation-provider';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Badge } from '@/components/ui/badge';
import { PageSpinner } from '@/components/ui/page-spinner';
import { ErrorState } from '@/components/ui/error-state';
import { PageHeader } from '@/components/layout/page-header';
import { NotFoundState } from '@/components/ui/not-found-state';
import { VirtualizedPersonRail } from '@/components/media/virtualized-person-rail';
import { QualityProfileSheet, QualityProfileValue } from '@/components/media/quality-profile-sheet';
import {
  Drawer,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
  DrawerDescription,
  DrawerFooter,
  DrawerClose,
} from '@/components/ui/drawer';
import {
  ResponsiveMenu,
  ResponsiveMenuActionItem,
  ResponsiveMenuLinkItem,
  ResponsiveMenuSeparator,
} from '@/components/ui/responsive-menu';
import {
  Bookmark,
  Eye,
  EyeOff,
  Bell,
  MoreHorizontal,
  Search,
  RefreshCw,
  Trash2,
  Pencil,
  Loader2,
  Star,
  Film,
  FileText,
  FileEdit,
  FileStack,
  ExternalLink,
  Sparkles,
} from 'lucide-react';
import { toast } from 'sonner';
import { getImageUrl } from '@/components/media/media-card';
import { formatDate } from '@/lib/date-format';
import { isFilmNotReleased, nextFilmRelease } from '@/lib/film-releases';
import type { RadarrMovie, RadarrCredit, DiscoverMovieFullDetail } from '@/types';
import { isProtectedApiImageSrc, toCachedImageSrc } from '@/lib/image';
import { crewRolePriority } from '@/lib/crew-priority';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { queryKeys } from '@/lib/query-keys';
import { usePinInstance } from '@/lib/hooks/use-pin-instance';
import { invalidateAfterLibraryRemove, invalidateMovies, patchLibraryMonitored } from '@/lib/query-invalidation';
import { useQualityProfiles, useTags } from '@/lib/hooks/use-reference-data';
import { useRemoveQueriesOnUnmount } from '@/lib/hooks/use-remove-queries-on-unmount';
import { pollCommand } from '@/lib/arr-command';
import { useExternalUrls, useExternalUrlResolver } from '@/lib/hooks/use-external-urls';
import { formatBytes } from '@/lib/format';
import Link from '@/components/ui/app-link';
import { DiscoverFilterChip } from '@/components/discover/discover-filter-chip';
import { DiscoverVideoRail } from '@/components/discover/discover-video-rail';
import { DiscoverMediaRail } from '@/components/discover/discover-media-rail';
import { DiscoverWatchProvidersSection } from '@/components/discover/discover-watch-providers';
import { RenamePreviewDialog } from '@/components/media/rename-preview-dialog';
import { WatchlistAddDialog } from '@/components/watchlist/watchlist-add-dialog';
import { useWatchlistEntry, WatchlistSavedDialog } from '@/components/watchlist/watchlist-saved';
import { ScheduledAlertDialog } from '@/components/scheduled-alerts/scheduled-alert-dialog';
import { useCan, useMe } from '@/components/permission-provider';
import { useSourceChipLabel } from '@/components/use-instance-labels';
import {
  hasWatchLookupIdentity,
  useWatchLookup,
  useWatchStatus,
} from '@/components/jellyfin/watch-status-provider';
import { MarkWatchedMenuItem } from '@/components/jellyfin/mark-watched-button';
import { PlayInHelprrButton } from '@/components/jellyfin/play-in-helprr-button';
import { formatRatingVotes, movieRatingItems, type RatingItem } from '@/lib/arr-ratings';
import { buildMarkWatchedContextAction } from '@/lib/mark-watched-context-action';
import { arrEditHref, arrInteractiveSearchHref, arrManageHref } from '@/lib/arr-edit-href';
import { WatchStatusInline } from '@/components/jellyfin/watch-status-indicator';
import { QuickContextMenu, type ContextActionGroup } from '@/components/ui/quick-context-menu';
import { MediaDownloadProgress } from '@/components/media/media-download-progress';
import { formatLanguageCode, formatRegionCodes } from '@/lib/media-locale';
import { parentPath } from '@/lib/paths';

export default function MovieDetailPage() {
  const { id } = useParams();
  const movieId = Number(id);
  const instance = useSearchParams().get('instance') ?? undefined;
  const queryClient = useQueryClient();
  const removeOnUnmount = useRemoveQueriesOnUnmount();
  const contentScrollRef = useRef<HTMLDivElement>(null);
  const router = useRouter();

  // Movie detail — TanStack's cache gives instant paint on back-nav (gcTime)
  // without a bespoke snapshot. 404 → null (not an error) so "not found" renders.
  const movieQuery = useQuery({
    queryKey: queryKeys.detail('radarr', movieId, instance),
    queryFn: async ({ signal }): Promise<RadarrMovie | null> => {
      const response = await arrMutationFetch(instance, `/api/radarr/${movieId}`, { signal });
      if (response.ok) return (await response.json()) as RadarrMovie;
      let message = '';
      try {
        const payload = (await response.json()) as { error?: string };
        message = payload.error ?? '';
      } catch {
        // ignore invalid error payloads
      }
      if (response.status === 404 || /not found|does not exist/i.test(message)) return null;
      throw new ApiError(response.status, message || `Failed to fetch movie (${response.status})`);
    },
    enabled: Number.isFinite(movieId),
  });
  const movie = movieQuery.data ?? null;
  usePinInstance(instance, movie?.instanceId);
  const loading = movieQuery.isLoading;
  const [deleting, setDeleting] = useState(false);
  const [showDelete, setShowDelete] = useState(false);
  const [showQualityProfile, setShowQualityProfile] = useState(false);
  const [deleteFiles, setDeleteFiles] = useState(false);
  const [addExclusion, setAddExclusion] = useState(false);
  const [actionLoading, setActionLoading] = useState('');
  const monitorQueue = useRef<Promise<void>>(Promise.resolve());
  const [overviewExpanded, setOverviewExpanded] = useState(false);
  const [showRenamePreview, setShowRenamePreview] = useState(false);
  const [showAddWatchlist, setShowAddWatchlist] = useState(false);
  const [showScheduleAlert, setShowScheduleAlert] = useState(false);
  const [showSavedWatchlist, setShowSavedWatchlist] = useState(false);
  // Saved from here or from Discover: the bookmark shows it, and a tap offers
  // to take it off rather than save it again.
  const watchlistEntry = useWatchlistEntry(
    movie ? { mediaType: 'movie', tmdbId: movie.tmdbId, arr: [{ instanceId: instance, id: movie.id }] } : null,
  );
  const openWatchlist = () => (watchlistEntry ? setShowSavedWatchlist(true) : setShowAddWatchlist(true));
  const externalUrls = useExternalUrls();
  const radarrExternalUrl = useExternalUrlResolver()('RADARR', instance);
  const [jellyfinLoading, setJellyfinLoading] = useState(false);
  // TMDB enrichment, fetched once the movie (and its tmdbId) is known.
  const tmdbQuery = useQuery({
    // Shares queryKeys.discoverDetail('movie', tmdbId) with /discover/movie/[id],
    // so use the same throwing jsonFetcher — caching `null` here would otherwise
    // surface as a false "not found" on the discover page reading the shared slot.
    // A failed enrichment just leaves tmdbData null (graceful) via `data ?? null`.
    queryKey: queryKeys.discoverDetail('movie', movie?.tmdbId),
    queryFn: jsonFetcher<DiscoverMovieFullDetail>(`/api/discover/movie/${movie?.tmdbId}`),
    enabled: !!movie?.tmdbId,
    staleTime: 30 * 60_000,
  });
  const tmdbData = tmdbQuery.data ?? null;
  // Hold the backdrop's space while the first TMDB request is out, so the page
  // does not jump down when the backdrop arrives. Not without TMDB, and not
  // through a retry, so a failure falls back to the flat layout quickly.
  const tmdbConfigured = useMe()?.tmdbConfigured === true;
  const showBackdropHero = !!tmdbData?.backdropPath
    || (tmdbConfigured && tmdbQuery.isLoading && tmdbQuery.failureCount === 0);

  const sourceChipLabel = useSourceChipLabel();
  const canEditMonitoring = useCan('movies.editMonitoring');
  const canEditTags = useCan('movies.editTags');
  const canChangePath = useCan('movies.changePath');
  const canManageActivity = useCan('activity.manage');
  const canDeleteMovie = useCan('movies.delete');
  const canManageFiles = useCan('movies.manageFiles');
  const canScheduleAlert = useCan('scheduledAlerts.edit');
  const canViewAnime = useCan('anime.view');
  const movieWatchQuery = {
    kind: 'movie' as const,
    tmdbId: movie?.tmdbId,
    imdbId: movie?.imdbId,
  };
  const lookupWatch = useWatchLookup(hasWatchLookupIdentity(movieWatchQuery));
  const { setWatched, canWrite: canSetWatched, isWriting: isWritingWatched } = useWatchStatus();
  const movieWatch = lookupWatch(movieWatchQuery);
  const watchedContextAction = movie
    ? buildMarkWatchedContextAction({
        status: movieWatch,
        canWrite: canSetWatched,
        isWriting: isWritingWatched,
        setWatched,
      })
    : null;
  const canEditMovie = canEditMonitoring || canEditTags || canChangePath;

  // Reference data — shared (and deduped) with the list / edit pages. Without
  // Movies access the page can only say so: the movie's own request is the
  // one that answers, and these would only add more 403s.
  const canViewMovies = useCan('movies.view');
  const { data: qualityProfiles = [] } = useQualityProfiles('radarr', instance, canViewMovies);
  const { data: tags = [] } = useTags('radarr', instance, canViewMovies);
  // Cast/crew, fetched in the background once the movie is loaded.
  const { data: credits = [] } = useQuery({
    queryKey: queryKeys.credits('radarr', movieId, instance),
    queryFn: async ({ signal }): Promise<RadarrCredit[]> => {
      const r = await arrMutationFetch(instance, `/api/radarr/credit?movieId=${movieId}`, { signal });
      return r.ok ? ((await r.json()) as RadarrCredit[]) : [];
    },
    enabled: !!movie,
    staleTime: 5 * 60_000,
  });

  async function handleOpenInJellyfin() {
    if (!movie || !externalUrls.JELLYFIN) return;
    const popup = window.open('', '_blank');
    if (!popup) {
      toast.error('Popup blocked');
      return;
    }

    setJellyfinLoading(true);
    try {
      const params = new URLSearchParams();
      if (movie.imdbId) params.set('imdbId', movie.imdbId);
      if (movie.tmdbId) params.set('tmdbId', String(movie.tmdbId));
      if (!params.toString()) {
        popup.close();
        toast.error('No provider IDs available');
        return;
      }
      const res = await fetch(`/api/jellyfin/lookup?${params}`);
      const data = res.ok ? await res.json() : null;
      if (data?.itemId) {
        popup.location.href = `${externalUrls.JELLYFIN}/web/index.html#!/details?id=${data.itemId}`;
      } else {
        popup.close();
        toast.error('Not found in Jellyfin');
      }
    } catch {
      popup.close();
      toast.error('Jellyfin lookup failed');
    } finally {
      setJellyfinLoading(false);
    }
  }

  const ratingItems = useMemo<RatingItem[]>(() => movieRatingItems(movie?.ratings), [movie?.ratings]);

  async function handleSearch() {
    if (!movie) return;
    setActionLoading('search');
    try {
      const res = await arrMutationFetch(instance, '/api/radarr/command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'MoviesSearch', movieIds: [movie.id] }),
      });
      if (!res.ok) throw new Error(`MoviesSearch → ${res.status}`);
      toast.success('Search started');
    } catch (e) { handleAuthError(e); toast.error('Search failed'); }
    finally { setActionLoading(''); }
  }

  async function handleRefresh() {
    if (!movie) return;
    setActionLoading('refresh');
    try {
      const res = await arrMutationFetch(instance, '/api/radarr/command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'RefreshMovie', movieId: movie.id }),
      });
      if (!res.ok) throw new Error('Refresh failed');
      const command = await res.json() as { id?: number };
      toast.success('Refresh started');
      const status = command.id ? await pollCommand('radarr', command.id, instance) : 'completed';
      invalidateMovies(queryClient);
      await movieQuery.refetch();
      if (status === 'completed') toast.success('Refresh complete');
      else if (status === 'timeout') toast.warning('Refresh still running');
      else toast.error('Refresh failed');
    } catch (e) { handleAuthError(e); toast.error('Refresh failed'); }
    finally { setActionLoading(''); }
  }

  async function handleToggleMonitored() {
    if (movie) await setMonitored(movie, !movie.monitored);
  }

  // Monitor writes for this movie run one at a time, so an Undo tapped while
  // another write is still in flight runs after it and its intent wins.
  function setMonitored(fallback: RadarrMovie, monitored: boolean) {
    const run = monitorQueue.current.then(() => putMonitored(fallback, monitored));
    monitorQueue.current = run;
    return run;
  }

  async function putMonitored(fallback: RadarrMovie, monitored: boolean) {
    // Send the latest cached movie when the write runs, so edits made meanwhile survive.
    const base = queryClient.getQueryData<RadarrMovie | null>(queryKeys.detail('radarr', movieId, instance)) ?? fallback;
    setActionLoading('monitor');
    try {
      const res = await arrMutationFetch(instance, `/api/radarr/${base.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...base, monitored }),
      });
      if (res.ok) {
        const updated = await res.json();
        queryClient.setQueryData(queryKeys.detail('radarr', movieId, instance), updated);
        patchLibraryMonitored(queryClient, 'radarr', { itemId: movieId, instanceId: instance, monitored: updated.monitored });
        if (updated.monitored) toast.success('Now monitored');
        // Unmonitoring is a library change, so a stray tap must be recoverable.
        else toast.success('Unmonitored', {
          action: { label: 'Undo', onClick: () => { void setMonitored(updated, true); } },
        });
      } else toast.error('Failed to update');
    } catch (e) { handleAuthError(e); toast.error('Failed to update'); }
    finally { setActionLoading(''); }
  }

  async function handleDelete() {
    if (!movie) return;
    setDeleting(true);
    try {
      const res = await arrMutationFetch(instance ?? movie.instanceId, `/api/radarr/${movie.id}?deleteFiles=${deleteFiles}&addImportListExclusion=${addExclusion}`, { method: 'DELETE' });
      if (!res.ok) throw new Error(`Delete failed (${res.status})`);
      invalidateMovies(queryClient);
      invalidateAfterLibraryRemove(queryClient, 'radarr', [{ id: movie.id, instanceId: instance ?? movie.instanceId }]);
      removeOnUnmount(queryKeys.detail('radarr', movie.id, instance));
      toast.success('Movie deleted');
      router.push('/movies');
    } catch (e) { handleAuthError(e); toast.error('Delete failed'); }
    finally { setDeleting(false); }
  }

  if (loading && !movie) {
    return <><PageHeader title="Movie" /><PageSpinner /></>;
  }

  // Fetch failure is not "not found": only a confirmed 404 resolves to null.
  if (movieQuery.isError && !movie) {
    // A refusal is not an outage, and retrying it can't help.
    const forbidden = movieQuery.error instanceof ApiError && movieQuery.error.status === 403;
    return (
      <>
        <PageHeader title="Movie" />
        <ErrorState
          message={forbidden ? "You don't have access to Movies." : "Couldn't load this movie. Radarr may be unreachable."}
          onRetry={forbidden ? undefined : () => movieQuery.refetch()}
          retrying={movieQuery.isFetching}
        />
      </>
    );
  }

  if (!movie) {
    return <><PageHeader title="Movie" /><NotFoundState message="Movie not found" /></>;
  }

  const poster = getImageUrl(movie.images, 'poster', 'radarr');
  const qualityProfile = qualityProfiles.find((qp) => qp.id === movie.qualityProfileId);
  const movieTags = tags.filter((t) => movie.tags.includes(t.id));
  const rootFolder = movie.path ? parentPath(movie.path) : '';
  // A film not out yet is not missing anything (Activity → Missing reads it the same way).
  const notReleased = !movie.hasFile && isFilmNotReleased(movie);
  const nextRelease = notReleased ? nextFilmRelease(movie) : null;
  const movieFileSize = movie.movieFile?.size ?? movie.sizeOnDisk;

  // Extract media info from movie file if available
  const mediaInfo = movie.movieFile as (RadarrMovie['movieFile'] & {
    mediaInfo?: {
      videoCodec?: string;
      audioCodec?: string;
      audioChannels?: number;
      subtitles?: string;
      videoDynamicRange?: string;
      resolution?: string;
    };
  }) | undefined;

  const metadataRows: { label: string; value: string }[] = [];

  metadataRows.push({
    label: 'STATUS',
    value: movie.status.charAt(0).toUpperCase() + movie.status.slice(1),
  });

  if (movieFileSize > 0) {
    metadataRows.push({ label: 'SIZE', value: formatBytes(movieFileSize) });
  }

  if (movie.studio) {
    metadataRows.push({ label: 'STUDIO', value: movie.studio });
  }

  if (movie.genres?.length) {
    metadataRows.push({ label: 'GENRE', value: movie.genres.join(', ') });
  }

  if (mediaInfo?.mediaInfo?.videoCodec) {
    const vidParts = [mediaInfo.mediaInfo.videoCodec];
    if (mediaInfo.mediaInfo.resolution) vidParts.push(mediaInfo.mediaInfo.resolution);
    if (mediaInfo.mediaInfo.videoDynamicRange) vidParts.push(mediaInfo.mediaInfo.videoDynamicRange);
    metadataRows.push({ label: 'VIDEO', value: vidParts.join(' - ') });
  }

  if (mediaInfo?.mediaInfo?.audioCodec) {
    const audioParts = [mediaInfo.mediaInfo.audioCodec];
    if (mediaInfo.mediaInfo.audioChannels) audioParts.push(`${mediaInfo.mediaInfo.audioChannels}ch`);
    metadataRows.push({ label: 'AUDIO', value: audioParts.join(' ') });
  }

  if (mediaInfo?.mediaInfo?.subtitles) {
    metadataRows.push({ label: 'SUBTITLES', value: mediaInfo.mediaInfo.subtitles });
  }

  const originalLanguage = movie.originalLanguage?.name
    || formatLanguageCode(tmdbData?.originalLanguage);
  const productionCountries = formatRegionCodes(tmdbData?.originCountry);

  const infoRows: { label: string; value: string; onSelect?: () => void }[] = [
    {
      label: 'Quality Profile',
      value: qualityProfile?.name || 'Unknown',
      onSelect: () => setShowQualityProfile(true),
    },
    {
      label: 'Min. Availability',
      value: movie.minimumAvailability.charAt(0).toUpperCase() + movie.minimumAvailability.slice(1),
    },
    ...(movie.certification ? [{ label: 'Certification', value: movie.certification }] : []),
    ...(movie.runtime > 0 ? [{ label: 'Runtime', value: `${movie.runtime} min` }] : []),
    ...(originalLanguage ? [{ label: 'Original Language', value: originalLanguage }] : []),
    ...(productionCountries ? [{ label: 'Production Countries', value: productionCountries }] : []),
    ...(movieTags.length > 0
      ? [{ label: 'Tags', value: movieTags.map((t) => t.label).join(', ') }]
      : []),
    ...(movie.path ? [{ label: 'Path', value: movie.path }] : []),
    ...(rootFolder ? [{ label: 'Root Folder', value: rootFolder }] : []),
    ...(movie.inCinemas
      ? [{ label: 'In Cinemas', value: formatDate(new Date(movie.inCinemas)) }]
      : []),
    ...(movie.digitalRelease
      ? [{ label: 'Digital Release', value: formatDate(new Date(movie.digitalRelease)) }]
      : []),
    ...(movie.physicalRelease
      ? [{ label: 'Physical Release', value: formatDate(new Date(movie.physicalRelease)) }]
      : []),
    {
      label: 'Added',
      value: movie.added ? formatDate(new Date(movie.added)) : 'Unknown',
    },
  ];

  const contextActionGroups: ContextActionGroup[] = [
    {
      id: 'activity',
      actions: [
        ...(watchedContextAction ? [watchedContextAction] : []),
        ...(canEditMonitoring ? [{
          id: 'monitor', label: movie.monitored ? 'Unmonitor' : 'Monitor',
          icon: movie.monitored ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />,
          onSelect: () => { void handleToggleMonitored(); }, disabled: actionLoading === 'monitor',
        }] : []),
        ...(canManageActivity ? [
          { id: 'refresh', label: 'Refresh', icon: <RefreshCw className="h-4 w-4" />, onSelect: () => { void handleRefresh(); }, disabled: !!actionLoading },
          { id: 'search', label: 'Automatic Search', icon: <Search className="h-4 w-4" />, onSelect: () => { void handleSearch(); }, disabled: !!actionLoading },
          { id: 'interactive', label: 'Interactive Search', icon: <Search className="h-4 w-4" />, onSelect: () => router.push(arrInteractiveSearchHref({ kind: 'movie', movieId: movie.id }, movie.title, instance)), disabled: !!actionLoading },
        ] : []),
      ],
    },
    {
      id: 'organize',
      actions: [
        ...(canEditMovie ? [{ id: 'edit', label: 'Edit', icon: <Pencil className="h-4 w-4" />, href: arrEditHref('movie', movie.id, instance) }] : []),
        ...(canManageActivity && canManageFiles ? [{ id: 'rename', label: 'Preview Rename', icon: <FileEdit className="h-4 w-4" />, onSelect: () => setShowRenamePreview(true) }] : []),
        ...(canManageFiles ? [{ id: 'files', label: 'Manage Files', icon: <FileStack className="h-4 w-4" />, href: arrManageHref('movie', movie.id, movie.title, instance) }] : []),
      ],
    },
    {
      id: 'links',
      actions: [
        ...(canViewAnime && movie.genres?.includes('Animation') ? [{ id: 'anilist', label: 'Search on AniList', icon: <Sparkles className="h-4 w-4" />, href: `/anime/explore?search=${encodeURIComponent(movie.title)}` }] : []),
        ...(movie.imdbId ? [{ id: 'imdb', label: 'Open in IMDb', icon: <ExternalLink className="h-4 w-4" />, href: `https://www.imdb.com/title/${movie.imdbId}`, external: true }] : []),
        ...(radarrExternalUrl && movie.tmdbId ? [{ id: 'radarr', label: 'Open in Radarr', icon: <Film className="h-4 w-4" />, href: `${radarrExternalUrl}/movie/${movie.tmdbId}`, external: true }] : []),
        ...(externalUrls.JELLYFIN && (movie.imdbId || movie.tmdbId) ? [{ id: 'jellyfin', label: 'Open in Jellyfin', icon: <ExternalLink className="h-4 w-4" />, onSelect: () => { void handleOpenInJellyfin(); }, disabled: jellyfinLoading }] : []),
      ],
    },
    ...(canDeleteMovie ? [{ id: 'danger', actions: [{ id: 'delete', label: 'Delete', icon: <Trash2 className="h-4 w-4" />, onSelect: () => setShowDelete(true), destructive: true }] }] : []),
  ];

  return (
    <>
      {/* Header */}
      <PageHeader
        title={movie.title}
        rightContent={
          <>
            {/* Monitored toggle */}
            {canEditMonitoring && (
              <button
                onClick={handleToggleMonitored}
                disabled={actionLoading === 'monitor'}
                className="min-w-[44px] min-h-[44px] flex items-center justify-center text-primary"
                aria-label="Monitored"
                aria-pressed={movie.monitored}
                title={movie.monitored ? 'Monitored' : 'Not monitored'}
              >
                {actionLoading === 'monitor' ? (
                  <Loader2 className="h-5 w-5 animate-spin" />
                ) : movie.monitored ? (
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
              contentClassName="w-48"
              trigger={(
                <button className="min-w-[44px] min-h-[44px] flex items-center justify-center text-primary" aria-label="More actions">
                  <MoreHorizontal className="h-5 w-5" />
                </button>
              )}
            >
              {canManageActivity && (
                <ResponsiveMenuActionItem
                  onSelect={handleRefresh}
                  disabled={!!actionLoading}
                >
                  <RefreshCw className="h-4 w-4" />
                  Refresh
                </ResponsiveMenuActionItem>
              )}
              {canManageActivity && (
                <ResponsiveMenuActionItem
                  onSelect={handleSearch}
                  disabled={!!actionLoading}
                >
                  <Search className="h-4 w-4" />
                  Automatic Search
                </ResponsiveMenuActionItem>
              )}
              {canViewAnime && movie.genres?.includes('Animation') && (
                <ResponsiveMenuLinkItem href={`/anime/explore?search=${encodeURIComponent(movie.title)}`}>
                  <Sparkles className="h-4 w-4" />
                  Search on AniList
                </ResponsiveMenuLinkItem>
              )}
              {movie.imdbId && (
                <ResponsiveMenuActionItem
                  onSelect={() => window.open(`https://www.imdb.com/title/${movie.imdbId}`, '_blank')}
                >
                  <ExternalLink className="h-4 w-4" />
                  Open in IMDb
                </ResponsiveMenuActionItem>
              )}
              {radarrExternalUrl && movie.tmdbId && (
                <ResponsiveMenuLinkItem external href={`${radarrExternalUrl}/movie/${movie.tmdbId}`}>
                  <Film className="h-4 w-4" />
                  Open in Radarr
                </ResponsiveMenuLinkItem>
              )}
              {externalUrls.JELLYFIN && (movie?.imdbId || movie?.tmdbId) && (
                <ResponsiveMenuActionItem onSelect={handleOpenInJellyfin} disabled={jellyfinLoading}>
                  {jellyfinLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <ExternalLink className="h-4 w-4" />}
                  Open in Jellyfin
                </ResponsiveMenuActionItem>
              )}
              <MarkWatchedMenuItem status={movieWatch} />
              <ResponsiveMenuActionItem onSelect={openWatchlist}>
                <Bookmark className={watchlistEntry ? 'h-4 w-4 fill-current' : 'h-4 w-4'} />
                {watchlistEntry ? 'On Watchlist…' : 'Add to Watchlist…'}
              </ResponsiveMenuActionItem>
              {canScheduleAlert && (
                <ResponsiveMenuActionItem onSelect={() => setShowScheduleAlert(true)}>
                  <Bell className="h-4 w-4" />
                  Schedule alert…
                </ResponsiveMenuActionItem>
              )}
              {canEditMovie && (
                <ResponsiveMenuActionItem
                  onSelect={() => router.push(`/movies/${movie.id}/edit${instance ? `?instance=${instance}` : ''}`)}
                >
                  <Pencil className="h-4 w-4" />
                  Edit
                </ResponsiveMenuActionItem>
              )}
              {canManageActivity && canManageFiles && (
                <ResponsiveMenuActionItem onSelect={() => setShowRenamePreview(true)}>
                  <FileEdit className="h-4 w-4" />
                  Preview Rename
                </ResponsiveMenuActionItem>
              )}
              {canManageFiles && (
                <ResponsiveMenuActionItem
                  onSelect={() =>
                    router.push(
                      `/movies/${movie.id}/manage?title=${encodeURIComponent(movie.title)}${instance ? `&instance=${instance}` : ''}`
                    )
                  }
                >
                  <FileStack className="h-4 w-4" />
                  Manage Files
                </ResponsiveMenuActionItem>
              )}
              {canDeleteMovie && (
                <>
                  <ResponsiveMenuSeparator />
                  <ResponsiveMenuActionItem
                    destructive
                    onSelect={() => setShowDelete(true)}
                  >
                    <Trash2 className="h-4 w-4" />
                    Delete
                  </ResponsiveMenuActionItem>
                </>
              )}
            </ResponsiveMenu>
          </>
        }
      />

      <div
        ref={contentScrollRef}
        data-scroll-restoration-key="movie-detail"
        className="space-y-6 animate-content-in"
      >
        {/* Phones stack these in DOM order. On wide content areas .detail-grid
            (globals.css) puts the facts beside the overview and actions and runs
            everything else full width; the hero's poster and title head the
            facts column. */}
        <div className="@container">
          <div className="detail-grid detail-grid-movie flex flex-col gap-6">
            {/* Hero: Backdrop or flat poster layout. "Split" so the poster and
                title can open the grid's left column (globals.css). */}
            <div className="detail-hero detail-hero-split">
              {showBackdropHero ? (
                <>
                  {/* Backdrop image */}
                  <div className="detail-hero-banner relative -mx-2 md:-mx-6 h-[220px] overflow-hidden bg-muted/40">
                    {tmdbData?.backdropPath && (
                      <HeroImage
                        src={toCachedImageSrc(tmdbData.backdropPath, 'tmdb', { width: 1280 }) || tmdbData.backdropPath}
                        alt=""
                        fill
                        sizes="100vw"
                        className="object-cover"
                        priority
                        unoptimized
                      />
                    )}
                    <div className="absolute inset-0 bg-gradient-to-t from-background via-background/60 to-transparent light:via-background/25" />
                    {/* Watchlist + schedule alert icons — top right, mirrors discover hero */}
                    <div className="absolute top-2 right-2 flex items-center gap-1.5">
                      <button
                        type="button"
                        aria-label={watchlistEntry ? 'On your watchlist' : 'Add to watchlist'}
                        onClick={openWatchlist}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-background/55 backdrop-blur-md text-foreground hover:bg-background/80 shadow-md"
                      >
                        <Bookmark className={watchlistEntry ? 'h-3.5 w-3.5 fill-current' : 'h-3.5 w-3.5'} />
                      </button>
                      {canScheduleAlert && (
                        <button
                          type="button"
                          aria-label="Schedule alert"
                          onClick={() => setShowScheduleAlert(true)}
                          className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-background/55 backdrop-blur-md text-foreground hover:bg-background/80 shadow-md"
                        >
                          <Bell className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                  {/* Poster + info overlapping backdrop */}
                  <div className="detail-hero-identity -mt-[90px]">
                    <div className="relative flex gap-3.5">
                      <div className="w-[100px] shrink-0">
                        <QuickContextMenu label={`${movie.title} actions`} groups={contextActionGroups}>
                        <div className="relative aspect-[2/3] rounded-lg overflow-hidden bg-muted shadow-lg ring-1 ring-border/20">
                          {poster ? (
                            <FadeInImage
                              src={poster}
                              alt={movie.title}
                              fill
                              sizes="100px"
                              className="object-cover"
                              unoptimized={isProtectedApiImageSrc(poster)}
                            />
                          ) : (
                            <div className="absolute inset-0 flex items-center justify-center text-muted-foreground">
                              <Film className="h-8 w-8" />
                            </div>
                          )}
                        </div>
                        </QuickContextMenu>
                      </div>
                      <div className="flex-1 min-w-0 pt-[60px]">
                        <Badge
                          className={`mb-1.5 text-[10px] font-bold tracking-wide uppercase px-2 py-0.5 ${
                            movie.hasFile
                              ? 'bg-green-500/20 text-green-400 border-green-500/30'
                              : notReleased
                                ? 'bg-muted text-muted-foreground border-border'
                                : 'bg-red-500/20 text-red-400 border-red-500/30'
                          }`}
                          variant="outline"
                        >
                          {movie.hasFile ? 'Downloaded' : notReleased ? 'Not released yet' : 'Missing'}
                        </Badge>
                        <h1 className="text-xl font-bold leading-tight line-clamp-2">{movie.title}</h1>
                        <p className="text-sm text-muted-foreground mt-1">
                          {[
                            movie.year,
                            movie.runtime > 0 ? `${movie.runtime} min` : null,
                            movie.certification || null,
                          ]
                            .filter(Boolean)
                            .join(' \u00B7 ')}
                        </p>
                        {nextRelease && (
                          <p className="text-xs text-muted-foreground mt-1">{nextRelease.label} {formatDate(nextRelease.date)}</p>
                        )}
                        <WatchStatusInline status={movieWatch} className="mt-1.5" />
                        {ratingItems.length > 0 && (
                          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 mt-2">
                            {ratingItems.map((ri) => (
                              <div key={ri.label} className="flex items-center gap-1">
                                <Star className={`h-3 w-3 ${ri.color}`} />
                                <span className="text-sm font-semibold">{ri.score}</span>
                                <span className="text-[10px] text-muted-foreground">{ri.label}</span>
                                {ri.votes > 0 && <span className="text-[9px] text-muted-foreground">{formatRatingVotes(ri.votes)}</span>}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                  </div>
                  {tmdbData?.tagline && (
                    <p className="mt-3 text-sm italic text-muted-foreground">&ldquo;{tmdbData.tagline}&rdquo;</p>
                  )}
                  </div>
                </>
              ) : (
                // pt-3 keeps the poster clear of the flush page header (matches the
                // series no-backdrop layout).
                <div className="detail-hero-identity flex gap-4 pt-3">
                  <div className="w-[120px] shrink-0">
                    <QuickContextMenu label={`${movie.title} actions`} groups={contextActionGroups}>
                    <div className="relative aspect-[2/3] rounded-lg overflow-hidden bg-muted">
                      {poster ? (
                        <FadeInImage
                          src={poster}
                          alt={movie.title}
                          fill
                          sizes="120px"
                          className="object-cover"
                          unoptimized={isProtectedApiImageSrc(poster)}
                        />
                      ) : (
                        <div className="absolute inset-0 flex items-center justify-center text-muted-foreground">
                          <Film className="h-10 w-10" />
                        </div>
                      )}
                      <button
                        type="button"
                        aria-label={watchlistEntry ? 'On your watchlist' : 'Add to watchlist'}
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          openWatchlist();
                        }}
                        className="absolute top-1.5 right-1.5 inline-flex h-7 w-7 items-center justify-center rounded-full bg-background/55 backdrop-blur-md text-foreground hover:bg-background/80 shadow-md"
                      >
                        <Bookmark className={watchlistEntry ? 'h-3.5 w-3.5 fill-current' : 'h-3.5 w-3.5'} />
                      </button>
                    </div>
                    </QuickContextMenu>
                  </div>
                  <div className="flex-1 min-w-0 pt-1">
                    <Badge
                      className={`mb-1.5 text-[10px] font-bold tracking-wide uppercase px-2 py-0.5 ${
                        movie.hasFile
                          ? 'bg-green-500/20 text-green-400 border-green-500/30'
                          : notReleased
                            ? 'bg-muted text-muted-foreground border-border'
                            : 'bg-red-500/20 text-red-400 border-red-500/30'
                      }`}
                      variant="outline"
                    >
                      {movie.hasFile ? 'Downloaded' : notReleased ? 'Not released yet' : 'Missing'}
                    </Badge>
                    <h1 className="text-xl font-bold leading-tight line-clamp-2">{movie.title}</h1>
                    <p className="text-sm text-muted-foreground mt-1">
                      {[
                        movie.year,
                        movie.runtime > 0 ? `${movie.runtime} min` : null,
                        movie.certification || null,
                      ]
                        .filter(Boolean)
                        .join(' \u00B7 ')}
                    </p>
                    {nextRelease && (
                      <p className="text-xs text-muted-foreground mt-1">{nextRelease.label} {formatDate(nextRelease.date)}</p>
                    )}
                    <WatchStatusInline status={movieWatch} className="mt-1.5" />
                    {ratingItems.length > 0 && (
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 mt-2">
                        {ratingItems.map((ri) => (
                          <div key={ri.label} className="flex items-center gap-1">
                            <Star className={`h-3 w-3 ${ri.color}`} />
                            <span className="text-sm font-semibold">{ri.score}</span>
                            <span className="text-[10px] text-muted-foreground">{ri.label}</span>
                            {ri.votes > 0 && <span className="text-[9px] text-muted-foreground">{formatRatingVotes(ri.votes)}</span>}
                          </div>
                        ))}
                      </div>
                      )}
                    </div>
                </div>
              )}
            </div>

            <MediaDownloadProgress source="radarr" mediaId={movie.id} instanceId={instance ?? movie.instanceId} className="[grid-area:progress]" />

            {/* With no overview the actions open the right column (globals.css). */}
            <div className={`flex flex-col gap-6 ${movie.overview ? '[grid-area:actions]' : '[grid-area:overview]'}`}>
              {/* Straight into Helprr's own player when the title is in Jellyfin. */}
              <PlayInHelprrButton
                imdbId={movie.imdbId}
                tmdbId={movie.tmdbId}
                reserveSpace={movie.hasFile}
                className="h-10 w-full rounded-full"
              />

              {/* Pill buttons */}
              <div className="flex gap-3 empty:hidden">
                {canManageActivity && (
                  <Button
                    onClick={handleSearch}
                    disabled={!!actionLoading}
                    className="flex-1 rounded-full h-10"
                    variant="secondary"
                  >
                    {actionLoading === 'search' ? (
                      <Loader2 className="h-4 w-4 animate-spin mr-2" />
                    ) : (
                      <Search className="h-4 w-4 mr-2" />
                    )}
                    Automatic
                  </Button>
                )}
                {canManageActivity && (
                  <Button
                    onClick={() => router.push(arrInteractiveSearchHref({ kind: 'movie', movieId: movie.id }, movie.title, instance))}
                    className="flex-1 rounded-full h-10"
                    variant="secondary"
                  >
                    <Search className="h-4 w-4 mr-2" />
                    Interactive
                  </Button>
                )}
              </div>
              <div>
                <Button
                  onClick={() => router.push(`/movies/${movie.id}/files${instance ? `?instance=${instance}` : ''}`)}
                  className="w-full rounded-full h-10"
                  variant="secondary"
                >
                  <FileText className="h-4 w-4 mr-2" />
                  Files &amp; information
                </Button>
              </div>
            </div>

            {/* Metadata rows - borderless key-value */}
            {metadataRows.length > 0 && (
              <div className="[grid-area:facts]">
                {metadataRows.map((row) => (
                  <div
                    key={row.label}
                    className="flex justify-between items-start py-2.5 border-b border-border/40 last:border-b-0"
                  >
                    <span className="text-xs font-medium text-muted-foreground tracking-wide uppercase shrink-0">
                      {row.label}
                    </span>
                    <span className="text-sm text-right ml-4 truncate">{row.value}</span>
                  </div>
                ))}
              </div>
            )}

            {/* Overview - collapsible */}
            {movie.overview && (
              <div className="[grid-area:overview]">
                <div className="relative">
                  <p
                    className={`text-sm text-muted-foreground leading-relaxed ${
                      !overviewExpanded ? 'line-clamp-3' : ''
                    }`}
                  >
                    {movie.overview}
                  </p>
                  <button
                    onClick={() => setOverviewExpanded(!overviewExpanded)}
                    className="text-sm text-primary font-medium mt-1"
                  >
                    {overviewExpanded ? 'Show less' : 'Read more'}
                  </button>
                </div>
              </div>
            )}

            {/* Cast & Crew */}
            {credits.length > 0 && (
              <div className="min-w-0 [grid-area:cast]">
                <MovieCreditsSection credits={credits} movieId={movieId} instance={instance} />
              </div>
            )}

            {/* Information section */}
            <div className="[grid-area:info]">
              <h2 className="text-base font-semibold mb-2">Information</h2>
              <div className="detail-info-rows">
                {infoRows.map((row) => (
                  <div
                    key={row.label}
                    className="flex justify-between items-start py-2.5 border-b border-border/40 last:border-b-0"
                  >
                    <span className="text-sm text-muted-foreground shrink-0">{row.label}</span>
                    {row.onSelect ? (
                      <QualityProfileValue name={row.value} onOpen={row.onSelect} />
                    ) : (
                      <span className="text-sm text-right ml-4 max-w-[60%] break-words">{row.value}</span>
                    )}
                  </div>
                ))}
              </div>
            </div>

            <div className="min-w-0 space-y-6 empty:hidden [grid-area:rails]">
              {/* TMDB Enrichment Sections */}
              {tmdbData && (
                <>
                  {tmdbData.videos.length > 0 && (
                    <DiscoverVideoRail title="Videos" videos={tmdbData.videos} />
                  )}

                  {tmdbData.recommendations.length > 0 && (
                    <DiscoverMediaRail title="Recommendations" items={tmdbData.recommendations} />
                  )}

                  {tmdbData.similar.length > 0 && (
                    <DiscoverMediaRail title="Similar Movies" items={tmdbData.similar} />
                  )}

                  {tmdbData.watchProviders && (
                    <DiscoverWatchProvidersSection providers={tmdbData.watchProviders} />
                  )}

                  {tmdbData.productionCompanies.length > 0 && (
                    <div>
                      <h2 className="text-base font-semibold mb-2">Production</h2>
                      <div className="flex flex-wrap gap-2">
                        {tmdbData.productionCompanies.map((company) => {
                          const logoSrc = company.logoPath
                            ? toCachedImageSrc(
                                company.logoPath.startsWith('http') ? company.logoPath : `https://image.tmdb.org/t/p/w185${company.logoPath}`,
                                'tmdb'
                              )
                            : null;
                          return (
                            <DiscoverFilterChip
                              key={company.id}
                              href={`/discover?companies=${company.id}&companyName=${encodeURIComponent(company.name)}&contentType=movie`}
                              className="flex items-center gap-2 px-3 py-1.5 rounded-full border border-border/50 bg-accent/30"
                            >
                              {logoSrc && (
                                <div className="relative h-5 w-8 overflow-hidden rounded-[3px] bg-white">
                                  <FadeInImage
                                    src={logoSrc}
                                    alt={company.name}
                                    fill
                                    sizes="32px"
                                    className="object-contain p-0.5"
                                    unoptimized={isProtectedApiImageSrc(logoSrc)}
                                  />
                                </div>
                              )}
                              <span className="text-xs font-medium">{company.name}</span>
                            </DiscoverFilterChip>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {tmdbData.collection && (
                    <div>
                      <Link
                        href={`/discover/collection/${tmdbData.collection.id}`}
                        className="flex items-center gap-3 p-3 rounded-xl bg-muted/60 border border-border/40 hover:bg-muted transition-colors"
                      >
                        {tmdbData.collection.posterPath && (
                          <div className="relative w-12 h-[72px] rounded-lg overflow-hidden shrink-0">
                            <FadeInImage
                              src={toCachedImageSrc(tmdbData.collection.posterPath, 'tmdb') || tmdbData.collection.posterPath}
                              alt=""
                              fill
                              sizes="48px"
                              className="object-cover"
                              unoptimized
                            />
                          </div>
                        )}
                        <div className="flex-1 min-w-0">
                          <p className="text-xs text-muted-foreground uppercase tracking-wider">Part of</p>
                          <p className="text-sm font-medium line-clamp-1">{tmdbData.collection.name}</p>
                        </div>
                      </Link>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </div>

      </div>

      <RenamePreviewDialog
        open={showRenamePreview}
        onOpenChange={setShowRenamePreview}
        service="radarr"
        mediaId={movie.id}
        mediaTitle={movie.title}
        instanceId={instance}
      />

      <WatchlistAddDialog
        open={showAddWatchlist}
        onOpenChange={setShowAddWatchlist}
        draft={{
          source: 'RADARR',
          externalId: String(movie.id),
          mediaType: 'movie',
          title: movie.title,
          year: movie.year ?? null,
          posterUrl:
            movie.images?.find((i) => i.coverType === 'poster')?.remoteUrl ??
            movie.images?.find((i) => i.coverType === 'poster')?.url ??
            null,
          overview: movie.overview ?? null,
        }}
      />
      <WatchlistSavedDialog open={showSavedWatchlist} onOpenChange={setShowSavedWatchlist} entry={watchlistEntry} />

      {canScheduleAlert && (
        <ScheduledAlertDialog
          open={showScheduleAlert}
          onOpenChange={setShowScheduleAlert}
          draft={{
            source: 'RADARR',
            externalId: String(movie.id),
            mediaType: 'movie',
            title: movie.title,
            year: movie.year ?? null,
            posterUrl:
              movie.images?.find((i) => i.coverType === 'poster')?.remoteUrl ??
              movie.images?.find((i) => i.coverType === 'poster')?.url ??
              null,
            overview: movie.overview ?? null,
            instanceId: instance ?? null,
            href: `/movies/${movie.id}${instance ? `?instance=${instance}` : ''}`,
            releaseDate: movie.digitalRelease ?? movie.inCinemas ?? movie.physicalRelease ?? null,
          }}
        />
      )}

      {/* Delete Drawer (bottom sheet) */}
      <Drawer
        open={showDelete}
        onOpenChange={(open) => {
          // Opt in to deleting files and to the exclusion each time, as the shared delete dialog does.
          if (!open) {
            setDeleteFiles(false);
            setAddExclusion(false);
          }
          setShowDelete(open);
        }}
      >
        <DrawerContent size="content">
          <DrawerHeader>
            <DrawerTitle>Delete {movie.title}?</DrawerTitle>
            <DrawerDescription>
              This removes the movie from {sourceChipLabel({ source: 'radarr', instanceId: instance ?? movie.instanceId })}. Optionally delete the files on disk too. This
              action cannot be undone.
            </DrawerDescription>
          </DrawerHeader>
          <div className="px-4">
            <label className="flex min-h-11 items-center gap-2 text-sm cursor-pointer">
              <Checkbox
                checked={deleteFiles}
                onCheckedChange={(checked) => setDeleteFiles(checked === true)}
                disabled={deleting}
              />
              Also delete all files from disk
            </label>
            <label className="flex min-h-11 items-center gap-2 text-sm cursor-pointer">
              <Checkbox
                checked={addExclusion}
                onCheckedChange={(checked) => setAddExclusion(checked === true)}
                disabled={deleting}
              />
              Add import-list exclusion
            </label>
          </div>
          <DrawerFooter>
            <Button
              variant="destructive"
              onClick={handleDelete}
              disabled={deleting}
              className="w-full"
            >
              {deleting && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
              Delete Movie
            </Button>
            <DrawerClose asChild>
              <Button variant="outline" className="w-full">
                Cancel
              </Button>
            </DrawerClose>
          </DrawerFooter>
        </DrawerContent>
      </Drawer>

      <QualityProfileSheet
        service="radarr"
        instanceId={instance}
        profileId={movie.qualityProfileId}
        profileName={qualityProfile?.name}
        open={showQualityProfile}
        onOpenChange={setShowQualityProfile}
      />
    </>
  );
}

function MovieCreditsSection({ credits, movieId, instance }: { credits: RadarrCredit[]; movieId: number; instance?: string }) {
  const { cast, crew } = useMemo(() => {
    const castItems = credits
      .filter((c) => c.type === 'cast')
      .sort((a, b) => a.order - b.order)
      .map((person) => ({
        id: person.personTmdbId,
        name: person.personName,
        imagePath: person.images.find((img) => img.coverType === 'headshot')?.remoteUrl ?? null,
        subtitle: person.character,
        keySuffix: `cast-${person.id}-${person.character || ''}`,
      }));

    const seenCrew = new Set<string>();
    const crewItems = credits
      .filter((c) => c.type === 'crew')
      .filter((c) => {
        const key = `${c.personTmdbId}-${c.job}`;
        if (seenCrew.has(key)) return false;
        seenCrew.add(key);
        return true;
      })
      .sort((a, b) => crewRolePriority(a.job || '') - crewRolePriority(b.job || ''))
      .map((person) => ({
        id: person.personTmdbId,
        name: person.personName,
        imagePath: person.images.find((img) => img.coverType === 'headshot')?.remoteUrl ?? null,
        subtitle: person.job,
        keySuffix: `crew-${person.id}-${person.job || ''}`,
      }));

    return { cast: castItems, crew: crewItems };
  }, [credits]);

  return (
    <div className="space-y-3">
      {cast.length > 0 && (
        <VirtualizedPersonRail
          title="Cast"
          viewAllHref={`/movies/${movieId}/credits?type=cast${instance ? `&instance=${instance}` : ''}`}
          items={cast}
          cacheService="radarr"
        />
      )}
      {crew.length > 0 && (
        <VirtualizedPersonRail
          title="Crew"
          viewAllHref={`/movies/${movieId}/credits?type=crew${instance ? `&instance=${instance}` : ''}`}
          items={crew}
          cacheService="radarr"
        />
      )}
    </div>
  );
}
