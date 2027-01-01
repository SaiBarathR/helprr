'use client';

import { useRouteViewState } from '@/lib/hooks/use-route-view-state';
import { useCallback, useMemo, useRef, useState } from 'react';
import { HeroImage } from '@/components/media/hero-image';
import { FadeInImage } from '@/components/media/fade-in-image';
import Link from '@/components/ui/app-link';
import { useParams, useSearchParams } from 'next/navigation';
import { useAppRouter as useRouter } from '@/components/layout/navigation-provider';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Badge } from '@/components/ui/badge';
import { PageSpinner } from '@/components/ui/page-spinner';
import { ErrorState } from '@/components/ui/error-state';
import { PageHeader } from '@/components/layout/page-header';
import { NotFoundState } from '@/components/ui/not-found-state';
import { RenamePreviewDialog } from '@/components/media/rename-preview-dialog';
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
  Bell,
  MoreHorizontal,
  Search,
  RefreshCw,
  Trash2,
  Pencil,
  Loader2,
  Star,
  Disc3,
  FileText,
  FileEdit,
  ExternalLink,
  Eye,
  EyeOff,
} from 'lucide-react';
import { toast } from 'sonner';
import { getImageUrl } from '@/components/media/media-card';
import { formatDate } from '@/lib/date-format';
import { artistTrackState } from '@/lib/release-state';
import type { LidarrArtist, LidarrAlbum } from '@/types';
import { isProtectedApiImageSrc } from '@/lib/image';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { queryKeys } from '@/lib/query-keys';
import { usePinInstance } from '@/lib/hooks/use-pin-instance';
import { invalidateMusic, patchLibraryMonitored } from '@/lib/query-invalidation';
import { ApiError, arrMutationFetch, ensureArray, jsonFetcher } from '@/lib/query-fetch';
import { handleAuthError } from '@/lib/query-client';
import { useQualityProfiles, useMetadataProfiles, useTags } from '@/lib/hooks/use-reference-data';
import { pollCommand } from '@/lib/arr-command';
import { useExternalUrlResolver } from '@/lib/hooks/use-external-urls';
import { useRemoveQueriesOnUnmount } from '@/lib/hooks/use-remove-queries-on-unmount';
import { formatBytes } from '@/lib/format';
import { arrInteractiveSearchHref } from '@/lib/arr-edit-href';
import { useCan } from '@/components/permission-provider';
import { useSourceChipLabel } from '@/components/use-instance-labels';
import { ScheduledAlertDialog, type ScheduledAlertDraft } from '@/components/scheduled-alerts/scheduled-alert-dialog';
import { QuickContextMenu, type ContextActionGroup } from '@/components/ui/quick-context-menu';

// Known external providers surfaced as link chips (deduped by name, first wins).
const LINK_LABELS: Record<string, string> = {
  musicbrainz: 'MusicBrainz',
  spotify: 'Spotify',
  last: 'Last.fm',
  lastfm: 'Last.fm',
  discogs: 'Discogs',
  allmusic: 'AllMusic',
  wikidata: 'Wikidata',
  wikipedia: 'Wikipedia',
  imdb: 'IMDb',
  youtube: 'YouTube',
  deezer: 'Deezer',
  apple: 'Apple Music',
  tidal: 'Tidal',
  bandcamp: 'Bandcamp',
  genius: 'Genius',
  rateyourmusic: 'RateYourMusic',
  soundcloud: 'SoundCloud',
};

const ALBUM_TYPE_ORDER = ['Album', 'EP', 'Single', 'Broadcast', 'Other'];

function albumYear(album: LidarrAlbum): number | null {
  if (!album.releaseDate) return null;
  const y = new Date(album.releaseDate).getFullYear();
  return Number.isFinite(y) ? y : null;
}


export default function ArtistDetailPage() {
  const { id } = useParams();
  const artistId = Number(id);
  const instance = useSearchParams().get('instance') ?? undefined;
  const queryClient = useQueryClient();
  const removeOnUnmount = useRemoveQueriesOnUnmount();
  const contentScrollRef = useRef<HTMLDivElement>(null);
  const router = useRouter();

  // Artist + albums — TanStack cache gives instant back-nav paint (gcTime),
  // replacing the bespoke snapshot.
  // Instance-scoped albums key: ids repeat across Lidarr instances, so the cache
  // (and the optimistic monitor write below) must be keyed per instance.
  const albumsKey = ['lidarr', 'albums', instance ?? 'default', artistId] as const;
  const artistQuery = useQuery({
    queryKey: queryKeys.detail('lidarr', artistId, instance),
    queryFn: async ({ signal }): Promise<LidarrArtist | null> => {
      const r = await arrMutationFetch(instance, `/api/lidarr/${artistId}`, { signal });
      if (!r.ok) {
        if (r.status === 404) return null;
        throw new ApiError(r.status, `GET /api/lidarr/${artistId} → ${r.status}`);
      }
      return (await r.json()) as LidarrArtist;
    },
    enabled: Number.isFinite(artistId),
  });
  const albumsQuery = useQuery({
    queryKey: albumsKey,
    // Throw on !ok (instead of coercing to []) so a dead Lidarr renders the
    // discography error state below rather than "No albums found".
    queryFn: jsonFetcher<LidarrAlbum[]>(`/api/lidarr/${artistId}/albums`, instance),
    enabled: Number.isFinite(artistId),
    select: ensureArray,
  });
  const artist = artistQuery.data ?? null;
  usePinInstance(instance, artist?.instanceId);
  const albums = useMemo(() => albumsQuery.data ?? [], [albumsQuery.data]);
  // Reference data — shared (and deduped) with the list / edit / add pages.
  const { data: qualityProfiles = [] } = useQualityProfiles('lidarr', instance);
  const { data: metadataProfiles = [] } = useMetadataProfiles(instance);
  const { data: tags = [] } = useTags('lidarr', instance);
  const loading = artistQuery.isLoading;
  const [deleting, setDeleting] = useState(false);
  const [deleteFiles, setDeleteFiles] = useState(false);
  const [addExclusion, setAddExclusion] = useState(false);
  const [showDelete, setShowDelete] = useState(false);
  const [showQualityProfile, setShowQualityProfile] = useState(false);
  const [actionLoading, setActionLoading] = useState('');
  const [overviewExpanded, setOverviewExpanded] = useRouteViewState('overview-expanded', false);
  const [showRenamePreview, setShowRenamePreview] = useState(false);
  // Several albums can be on their way at once.
  const [albumMonitorPending, setAlbumMonitorPending] = useState<ReadonlySet<number>>(new Set());
  const lidarrExternalUrl = useExternalUrlResolver()('LIDARR', instance);

  const sourceChipLabel = useSourceChipLabel();
  const canEditMonitoring = useCan('music.editMonitoring');
  const canEditTags = useCan('music.editTags');
  const canChangePath = useCan('music.changePath');
  const canManageActivity = useCan('activity.manage');
  const canDeleteArtist = useCan('music.delete');
  const canManageFiles = useCan('music.manageFiles');
  const canScheduleAlert = useCan('scheduledAlerts.edit');
  const [showScheduleAlert, setShowScheduleAlert] = useState(false);
  // An alert on the artist's next album: every album Lidarr learns of with a date ahead.
  const alertArtistId = artist?.id;
  const alertTitle = artist?.artistName;
  const alertPoster = artist?.images?.find((i) => i.coverType === 'poster')?.remoteUrl ?? null;
  const alertDraft = useMemo((): ScheduledAlertDraft | null => (alertArtistId == null || !alertTitle ? null : {
    source: 'LIDARR',
    externalId: String(alertArtistId),
    mediaType: 'music',
    title: alertTitle,
    subtitle: 'Next album',
    posterUrl: alertPoster,
    instanceId: instance ?? null,
    href: `/music/${alertArtistId}${instance ? `?instance=${instance}` : ''}`,
  // eslint-disable-next-line react-hooks/preserve-manual-memoization -- one draft per artist and instance, so a re-render does not reset the open alert dialog
  }), [alertArtistId, alertTitle, alertPoster, instance]);
  const canEditArtist = canEditMonitoring || canEditTags || canChangePath;

  // eslint-disable-next-line react-hooks/preserve-manual-memoization -- keep the cache-write callback stable for the current artist and Lidarr instance
  const persistArtist = useCallback((next: LidarrArtist) => {
    queryClient.setQueryData(queryKeys.detail('lidarr', artistId, instance), next);
  // eslint-disable-next-line react-hooks/preserve-manual-memoization -- the URL instance string scopes artist cache writes and must remain a dependency
  }, [queryClient, artistId, instance]);

  async function handleSearch() {
    if (!artist) return;
    setActionLoading('search');
    try {
      const res = await arrMutationFetch(instance, '/api/lidarr/command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'ArtistSearch', artistId: artist.id }),
      });
      if (res.ok) toast.success('Search started');
      else toast.error('Search failed');
    } catch (e) { handleAuthError(e); toast.error('Search failed'); }
    finally { setActionLoading(''); }
  }

  async function handleRefresh() {
    if (!artist) return;
    setActionLoading('refresh');
    try {
      const res = await arrMutationFetch(instance, '/api/lidarr/command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'RefreshArtist', artistId: artist.id }),
      });
      if (!res.ok) throw new Error('Refresh failed');
      const command = await res.json() as { id?: number };
      toast.success('Refresh started');
      const status = command.id ? await pollCommand('lidarr', command.id, instance) : 'completed';
      invalidateMusic(queryClient);
      await Promise.all([artistQuery.refetch(), albumsQuery.refetch()]);
      if (status === 'completed') toast.success('Refresh complete');
      else if (status === 'timeout') toast.warning('Refresh still running');
      else toast.error('Refresh failed');
    } catch (e) { handleAuthError(e); toast.error('Refresh failed'); }
    finally { setActionLoading(''); }
  }

  async function handleToggleMonitored() {
    if (!artist) return;
    setActionLoading('monitor');
    try {
      const res = await arrMutationFetch(instance, `/api/lidarr/${artist.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...artist, monitored: !artist.monitored }),
      });
      if (res.ok) {
        const updated = await res.json();
        persistArtist(updated);
        patchLibraryMonitored(queryClient, 'lidarr', { itemId: artist.id, instanceId: instance, monitored: updated.monitored });
        toast.success(updated.monitored ? 'Now monitored' : 'Unmonitored');
      } else {
        toast.error('Failed to update');
      }
    } catch (e) { handleAuthError(e); toast.error('Failed to update'); }
    finally { setActionLoading(''); }
  }

  async function handleToggleAlbumMonitored(album: LidarrAlbum) {
    setAlbumMonitorPending((pending) => new Set(pending).add(album.id));
    const nextMonitored = !album.monitored;
    try {
      const res = await arrMutationFetch(instance, '/api/lidarr/album/monitor', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ albumIds: [album.id], monitored: nextMonitored }),
      });
      if (res.ok) {
        // On the list as it is now: another album's change may have landed meanwhile.
        queryClient.setQueryData<LidarrAlbum[]>(albumsKey, (current) => current?.map((a) => (a.id === album.id ? { ...a, monitored: nextMonitored } : a)));
      } else {
        toast.error('Failed to update album');
      }
    } catch (e) { handleAuthError(e); toast.error('Failed to update album'); }
    finally { setAlbumMonitorPending((pending) => new Set([...pending].filter((id) => id !== album.id))); }
  }

  async function handleDelete() {
    if (!artist) return;
    setDeleting(true);
    try {
      const res = await arrMutationFetch(instance ?? artist.instanceId, `/api/lidarr/${artist.id}?deleteFiles=${deleteFiles}&addImportListExclusion=${addExclusion}`, { method: 'DELETE' });
      if (res.ok) {
        invalidateMusic(queryClient);
        removeOnUnmount(queryKeys.detail('lidarr', artist.id, instance));
        toast.success('Artist deleted');
        router.push('/music');
      } else {
        toast.error('Delete failed');
      }
    } catch (e) { handleAuthError(e); toast.error('Delete failed'); }
    finally { setDeleting(false); }
  }

  const linkChips = useMemo(() => {
    if (!artist) return [] as { label: string; url: string }[];
    const chips: { label: string; url: string }[] = [];
    const seen = new Set<string>();
    if (artist.foreignArtistId) {
      chips.push({ label: 'MusicBrainz', url: `https://musicbrainz.org/artist/${artist.foreignArtistId}` });
      seen.add('musicbrainz');
    }
    for (const link of artist.links ?? []) {
      const key = link.name?.toLowerCase();
      if (!key || seen.has(key)) continue;
      const label = LINK_LABELS[key];
      if (!label) continue;
      seen.add(key);
      chips.push({ label, url: link.url });
    }
    return chips;
  }, [artist]);

  const groupedAlbums = useMemo(() => {
    const groups = new Map<string, LidarrAlbum[]>();
    for (const album of albums) {
      const type = album.albumType || 'Other';
      const arr = groups.get(type) ?? [];
      arr.push(album);
      groups.set(type, arr);
    }
    const orderedKeys = [
      ...ALBUM_TYPE_ORDER.filter((t) => groups.has(t)),
      ...[...groups.keys()].filter((t) => !ALBUM_TYPE_ORDER.includes(t)).sort(),
    ];
    return orderedKeys.map((type) => ({
      type,
      albums: [...(groups.get(type) ?? [])].sort(
        (a, b) => new Date(b.releaseDate || 0).getTime() - new Date(a.releaseDate || 0).getTime()
      ),
    }));
  }, [albums]);

  if (loading && !artist) {
    return <><PageHeader title="Artist" /><PageSpinner /></>;
  }

  // Fetch failure is not "not found": only a confirmed 404 resolves to null.
  if (artistQuery.isError && !artist) {
    // A refusal is not an outage, and retrying it can't help.
    const forbidden = artistQuery.error instanceof ApiError && artistQuery.error.status === 403;
    return (
      <>
        <PageHeader title="Artist" />
        <ErrorState
          message={forbidden ? "You don't have access to Music." : "Couldn't load this artist. Lidarr may be unreachable."}
          onRetry={forbidden ? undefined : () => artistQuery.refetch()}
          retrying={artistQuery.isFetching}
        />
      </>
    );
  }

  if (!artist) {
    return <><PageHeader title="Artist" /><NotFoundState message="Artist not found" /></>;
  }

  const poster = getImageUrl(artist.images, 'poster', 'lidarr');
  const fanart = getImageUrl(artist.images, 'fanart', 'lidarr', { width: 1280 });
  const qualityProfile = qualityProfiles.find((qp) => qp.id === artist.qualityProfileId);
  const metadataProfile = metadataProfiles.find((mp) => mp.id === artist.metadataProfileId);
  const artistTags = tags.filter((t) => artist.tags.includes(t.id));
  const stats = artist.statistics;
  const rating = artist.ratings?.value ?? 0;

  const infoRows: { label: string; value: string; onSelect?: () => void }[] = [
    { label: 'Status', value: artist.status ? artist.status.charAt(0).toUpperCase() + artist.status.slice(1) : 'Unknown' },
    ...(artist.artistType ? [{ label: 'Type', value: artist.artistType }] : []),
    ...(artist.disambiguation ? [{ label: 'Also known as', value: artist.disambiguation }] : []),
    { label: 'Quality Profile', value: qualityProfile?.name || 'Unknown', onSelect: () => setShowQualityProfile(true) },
    { label: 'Metadata Profile', value: metadataProfile?.name || 'Unknown' },
    ...(stats ? [{ label: 'Albums', value: String(stats.albumCount) }] : []),
    ...(stats ? [{ label: 'Tracks', value: `${stats.trackFileCount} / ${stats.totalTrackCount} (${Math.round(stats.percentOfTracks)}%)` }] : []),
    ...(stats && stats.sizeOnDisk > 0 ? [{ label: 'Size on Disk', value: formatBytes(stats.sizeOnDisk) }] : []),
    ...(artistTags.length > 0 ? [{ label: 'Tags', value: artistTags.map((t) => t.label).join(', ') }] : []),
    ...(artist.path ? [{ label: 'Path', value: artist.path }] : []),
    ...(artist.added ? [{ label: 'Added', value: formatDate(new Date(artist.added)) }] : []),
  ];

  // Counted from the albums already out once they have loaded, kept through a
  // failed background refetch (Lidarr's own totals include albums still to
  // come); until then, from the artist's totals.
  const trackState = albumsQuery.data
    ? artistTrackState(albumsQuery.data)
    : !!stats && stats.totalTrackCount > 0 && stats.trackFileCount >= stats.totalTrackCount ? 'complete' : 'missing';
  const badge = {
    complete: { label: 'Complete', className: 'bg-green-500/20 text-green-400 border-green-500/30' },
    notReleased: { label: 'Not released yet', className: 'bg-muted text-muted-foreground border-border' },
    missing: { label: 'Missing tracks', className: 'bg-red-500/20 text-red-400 border-red-500/30' },
  }[trackState];

  const artistContextGroups: ContextActionGroup[] = [
    {
      id: 'activity',
      actions: [
        ...(canEditMonitoring ? [{ id: 'monitor', label: artist.monitored ? 'Unmonitor' : 'Monitor', icon: artist.monitored ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />, onSelect: () => { void handleToggleMonitored(); }, disabled: actionLoading === 'monitor' }] : []),
        ...(canManageActivity ? [
          { id: 'refresh', label: 'Refresh & Scan', icon: <RefreshCw className="h-4 w-4" />, onSelect: () => { void handleRefresh(); }, disabled: !!actionLoading },
          { id: 'search', label: 'Search Monitored Albums', icon: <Search className="h-4 w-4" />, onSelect: () => { void handleSearch(); }, disabled: !!actionLoading },
        ] : []),
      ],
    },
    {
      id: 'manage',
      actions: [
        ...(canEditArtist ? [{ id: 'edit', label: 'Edit', icon: <Pencil className="h-4 w-4" />, href: `/music/${artist.id}/edit${instance ? `?instance=${instance}` : ''}` }] : []),
        ...(canManageActivity && canManageFiles ? [{ id: 'rename', label: 'Preview Rename', icon: <FileEdit className="h-4 w-4" />, onSelect: () => setShowRenamePreview(true) }] : []),
        { id: 'files', label: 'Files & information', icon: <FileText className="h-4 w-4" />, href: `/music/${artist.id}/files${instance ? `?instance=${instance}` : ''}` },
      ],
    },
    {
      id: 'links',
      actions: [
        ...(lidarrExternalUrl && artist.foreignArtistId ? [{ id: 'lidarr', label: 'Open in Lidarr', icon: <Disc3 className="h-4 w-4" />, href: `${lidarrExternalUrl}/artist/${artist.foreignArtistId}`, external: true }] : []),
        ...(artist.foreignArtistId ? [{ id: 'musicbrainz', label: 'Open in MusicBrainz', icon: <ExternalLink className="h-4 w-4" />, href: `https://musicbrainz.org/artist/${artist.foreignArtistId}`, external: true }] : []),
      ],
    },
    ...(canDeleteArtist ? [{ id: 'danger', actions: [{ id: 'delete', label: 'Delete', icon: <Trash2 className="h-4 w-4" />, onSelect: () => setShowDelete(true), destructive: true }] }] : []),
  ];

  return (
    <>
      <PageHeader
        title={artist.artistName}
        rightContent={
          <>
            {canEditMonitoring && (
              <button
                onClick={handleToggleMonitored}
                disabled={actionLoading === 'monitor'}
                className="min-w-[44px] min-h-[44px] flex items-center justify-center text-primary"
                aria-label="Monitored"
                aria-pressed={artist.monitored}
                title={artist.monitored ? 'Monitored' : 'Not monitored'}
              >
                {actionLoading === 'monitor' ? (
                  <Loader2 className="h-5 w-5 animate-spin" />
                ) : artist.monitored ? (
                  <Eye className="h-5 w-5" />
                ) : (
                  <EyeOff className="h-5 w-5 text-muted-foreground" />
                )}
              </button>
            )}

            <ResponsiveMenu
              title="More actions"
              actions
              align="end"
              contentClassName="w-52"
              trigger={(
                <button className="min-w-[44px] min-h-[44px] flex items-center justify-center text-primary" aria-label="More actions">
                  <MoreHorizontal className="h-5 w-5" />
                </button>
              )}
            >
              {canManageActivity && (
                <ResponsiveMenuActionItem onSelect={handleRefresh} disabled={!!actionLoading}>
                  <RefreshCw className="h-4 w-4" />
                  Refresh &amp; Scan
                </ResponsiveMenuActionItem>
              )}
              {canManageActivity && (
                <ResponsiveMenuActionItem onSelect={handleSearch} disabled={!!actionLoading}>
                  <Search className="h-4 w-4" />
                  Search Monitored Albums
                </ResponsiveMenuActionItem>
              )}
              {canScheduleAlert && (
                <ResponsiveMenuActionItem onSelect={() => setShowScheduleAlert(true)}>
                  <Bell className="h-4 w-4" />
                  Alert on next album…
                </ResponsiveMenuActionItem>
              )}
              {lidarrExternalUrl && artist.foreignArtistId && (
                <ResponsiveMenuLinkItem external href={`${lidarrExternalUrl}/artist/${artist.foreignArtistId}`}>
                  <Disc3 className="h-4 w-4" />
                  Open in Lidarr
                </ResponsiveMenuLinkItem>
              )}
              {artist.foreignArtistId && (
                <ResponsiveMenuActionItem
                  onSelect={() => window.open(`https://musicbrainz.org/artist/${artist.foreignArtistId}`, '_blank')}
                >
                  <ExternalLink className="h-4 w-4" />
                  Open in MusicBrainz
                </ResponsiveMenuActionItem>
              )}
              {canEditArtist && (
                <ResponsiveMenuActionItem onSelect={() => router.push(`/music/${artist.id}/edit${instance ? `?instance=${instance}` : ''}`)}>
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
              {canDeleteArtist && (
                <>
                  <ResponsiveMenuSeparator />
                  <ResponsiveMenuActionItem destructive onSelect={() => setShowDelete(true)}>
                    <Trash2 className="h-4 w-4" />
                    Delete
                  </ResponsiveMenuActionItem>
                </>
              )}
            </ResponsiveMenu>
          </>
        }
      />

      <div ref={contentScrollRef} data-scroll-restoration-key="artist-detail" className="@container space-y-6 animate-content-in">
        {/* Hero */}
        {fanart ? (
          <div className="-mx-2 md:-mx-6">
            <div className="relative w-full h-[220px] overflow-hidden bg-muted/40">
              <HeroImage
                src={fanart}
                alt=""
                fill
                sizes="100vw"
                className="object-cover"
                priority
                unoptimized={isProtectedApiImageSrc(fanart)}
              />
              <div className="absolute inset-0 bg-gradient-to-t from-background via-background/60 to-transparent light:via-background/25" />
            </div>
            <div className="relative -mt-[90px] px-2 md:px-6 flex gap-3.5">
              <div className="w-[100px] shrink-0">
                <QuickContextMenu label={`${artist.artistName} actions`} groups={artistContextGroups}>
                <div className="relative aspect-[2/3] rounded-lg overflow-hidden bg-muted shadow-lg ring-1 ring-border/20">
                  {poster ? (
                    <FadeInImage src={poster} alt={artist.artistName} fill sizes="100px" className="object-cover" unoptimized={isProtectedApiImageSrc(poster)} />
                  ) : (
                    <div className="absolute inset-0 flex items-center justify-center text-muted-foreground"><Disc3 className="h-8 w-8" /></div>
                  )}
                </div>
                </QuickContextMenu>
              </div>
              <div className="flex-1 min-w-0 pt-[60px]">
                <Badge
                  className={`mb-1.5 text-[10px] font-bold tracking-wide uppercase px-2 py-0.5 ${badge.className}`}
                  variant="outline"
                >
                  {badge.label}
                </Badge>
                <h1 className="text-xl font-bold leading-tight line-clamp-2">{artist.artistName}</h1>
                <p className="text-sm text-muted-foreground mt-1">
                  {[artist.artistType, artist.status ? artist.status.charAt(0).toUpperCase() + artist.status.slice(1) : null].filter(Boolean).join(' · ')}
                </p>
                {rating > 0 && (
                  <div className="flex items-center gap-1 mt-2">
                    <Star className="h-3 w-3 text-yellow-500 fill-yellow-500" />
                    <span className="text-sm font-semibold">{rating.toFixed(1)}</span>
                    {artist.ratings?.votes ? <span className="text-[10px] text-muted-foreground">{artist.ratings.votes} {artist.ratings.votes === 1 ? 'vote' : 'votes'}</span> : null}
                  </div>
                )}
              </div>
            </div>
          </div>
        ) : (
          // pt-3 keeps the poster clear of the flush page header (matches the
          // series no-backdrop layout).
          <div className="flex gap-4 pt-3">
            <div className="w-[120px] shrink-0">
              <QuickContextMenu label={`${artist.artistName} actions`} groups={artistContextGroups}>
              <div className="relative aspect-[2/3] rounded-lg overflow-hidden bg-muted">
                {poster ? (
                  <FadeInImage src={poster} alt={artist.artistName} fill sizes="120px" className="object-cover" unoptimized={isProtectedApiImageSrc(poster)} />
                ) : (
                  <div className="absolute inset-0 flex items-center justify-center text-muted-foreground"><Disc3 className="h-10 w-10" /></div>
                )}
              </div>
              </QuickContextMenu>
            </div>
            <div className="flex-1 min-w-0 pt-1">
              <Badge
                className={`mb-1.5 text-[10px] font-bold tracking-wide uppercase px-2 py-0.5 ${badge.className}`}
                variant="outline"
              >
                {badge.label}
              </Badge>
              <h1 className="text-xl font-bold leading-tight line-clamp-2">{artist.artistName}</h1>
              <p className="text-sm text-muted-foreground mt-1">
                {[artist.artistType, artist.status ? artist.status.charAt(0).toUpperCase() + artist.status.slice(1) : null].filter(Boolean).join(' · ')}
              </p>
              {rating > 0 && (
                <div className="flex items-center gap-1 mt-2">
                  <Star className="h-3 w-3 text-yellow-500 fill-yellow-500" />
                  <span className="text-sm font-semibold">{rating.toFixed(1)}</span>
                  {artist.ratings?.votes ? <span className="text-[10px] text-muted-foreground">{artist.ratings.votes} {artist.ratings.votes === 1 ? 'vote' : 'votes'}</span> : null}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Genres */}
        {artist.genres?.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {artist.genres.slice(0, 12).map((g) => (
              <Badge key={g} variant="secondary" className="text-[10px] px-1.5 py-0">{g}</Badge>
            ))}
          </div>
        )}

        {/* Overview / bio */}
        {artist.overview && (
          <div>
            <p className={`text-sm text-muted-foreground leading-relaxed ${!overviewExpanded ? 'line-clamp-3' : ''}`}>
              {artist.overview}
            </p>
            <button onClick={() => setOverviewExpanded(!overviewExpanded)} className="text-sm text-primary font-medium mt-1">
              {overviewExpanded ? 'Show less' : 'Read more'}
            </button>
          </div>
        )}

        {/* Pill buttons: stacked on phones, side by side on wide pages. */}
        <div className="flex flex-col gap-6 @4xl:flex-row @4xl:gap-3">
          {canManageActivity && (
            <Button onClick={handleSearch} disabled={!!actionLoading} className="w-full rounded-full h-10 @4xl:flex-1" variant="secondary">
              {actionLoading === 'search' ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <Search className="h-4 w-4 mr-2" />}
              Search Monitored Albums
            </Button>
          )}
          <Button onClick={() => router.push(`/music/${artist.id}/files${instance ? `?instance=${instance}` : ''}`)} className="w-full rounded-full h-10 @4xl:flex-1" variant="secondary">
            <FileText className="h-4 w-4 mr-2" />
            Files &amp; information
          </Button>
        </div>

        {/* External links */}
        {linkChips.length > 0 && (
          <div>
            <h2 className="text-base font-semibold mb-2">Links</h2>
            <div data-scroll-restoration-key="artist-links" className="flex gap-2 overflow-x-auto pb-1 -mx-2 px-2 md:-mx-6 md:px-6 scrollbar-hide">
              {linkChips.map((chip) => (
                <a
                  key={chip.label}
                  href={chip.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="shrink-0 flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-border/50 bg-accent/30 text-xs font-medium hover:bg-accent transition-colors"
                >
                  <ExternalLink className="h-3 w-3" />
                  {chip.label}
                </a>
              ))}
            </div>
          </div>
        )}

        {/* Information */}
        <div>
          <h2 className="text-base font-semibold mb-2">Information</h2>
          <div className="detail-info-rows">
            {infoRows.map((row) => (
              <div key={row.label} className="flex justify-between items-start py-2.5 border-b border-border/40 last:border-b-0">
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

        {/* Discography */}
        <div className="space-y-5">
          <h2 className="text-base font-semibold">Discography</h2>
          {/* Albums failing must not read as an artist with no releases. */}
          {albumsQuery.isError && albums.length === 0 ? (
            <ErrorState
              compact
              message="Couldn't load this artist's albums."
              onRetry={() => albumsQuery.refetch()}
              retrying={albumsQuery.isFetching}
            />
          ) : albumsQuery.isLoading ? (
            <p className="text-sm text-muted-foreground">Loading albums…</p>
          ) : groupedAlbums.length === 0 ? (
            <p className="text-sm text-muted-foreground">No albums found for this artist.</p>
          ) : (
            groupedAlbums.map((group) => (
              <div key={group.type} className="space-y-2">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  {group.type}{group.type.endsWith('s') ? '' : group.albums.length === 1 ? '' : 's'} · {group.albums.length}
                </h3>
                <div className="space-y-2 @4xl:grid @4xl:grid-cols-2 @4xl:gap-2 @4xl:space-y-0">
                  {group.albums.map((album) => {
                    const cover = getImageUrl(album.images, 'cover', 'lidarr');
                    const year = albumYear(album);
                    const aStats = album.statistics;
                    const progress = aStats ? `${aStats.trackFileCount}/${aStats.totalTrackCount}` : '';
                    const albumHref = `/music/album/${album.id}${instance ? `?instance=${instance}` : ''}`;
                    const albumActions = [
                      { id: 'open', label: 'Open album', href: albumHref },
                      ...(canEditMonitoring ? [{ id: 'monitor', label: album.monitored ? 'Unmonitor album' : 'Monitor album', icon: album.monitored ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />, onSelect: () => { void handleToggleAlbumMonitored(album); }, disabled: albumMonitorPending.has(album.id) }] : []),
                      ...(canManageActivity ? [{
                        id: 'interactive',
                        label: 'Interactive search…',
                        icon: <Search className="h-4 w-4" />,
                        onSelect: () => router.push(arrInteractiveSearchHref({ kind: 'album', albumId: album.id }, album.title, instance)),
                      }] : []),
                    ];
                    return (
                      <div key={album.id} className="flex gap-3 rounded-xl bg-card p-2.5 hover:bg-muted/30 transition-colors">
                        <Link href={`/music/album/${album.id}${instance ? `?instance=${instance}` : ''}`} aria-label={album.title} className="relative shrink-0 h-14 w-14 rounded-md overflow-hidden bg-muted">
                          {cover ? (
                            <FadeInImage src={cover} alt={album.title} fill sizes="56px" className="object-cover" unoptimized={isProtectedApiImageSrc(cover)} />
                          ) : (
                            <div className="absolute inset-0 flex items-center justify-center text-muted-foreground"><Disc3 className="h-5 w-5" /></div>
                          )}
                          {album.monitored === false && <div className="absolute inset-0 bg-black/35" />}
                        </Link>
                        <QuickContextMenu label={`${album.title} actions`} actions={albumActions}>
                        <Link href={albumHref} className="flex-1 min-w-0">
                          <p className="text-sm font-medium truncate">{album.title}</p>
                          <div className="flex flex-wrap items-center gap-1.5 mt-0.5">
                            {year && <span className="text-xs text-muted-foreground">{year}</span>}
                            {album.secondaryTypes?.slice(0, 2).map((st) => (
                              <Badge key={st} variant="outline" className="text-[10px] px-1.5 py-0">{st}</Badge>
                            ))}
                            {progress && <span className="text-[10px] text-muted-foreground">{progress} tracks</span>}
                            {aStats && aStats.sizeOnDisk > 0 && <span className="text-[10px] text-muted-foreground">{formatBytes(aStats.sizeOnDisk)}</span>}
                            {album.ratings?.value ? (
                              <span className="flex items-center gap-0.5 text-[10px] text-muted-foreground">
                                <Star className="h-2.5 w-2.5 text-yellow-500 fill-yellow-500" />{album.ratings.value.toFixed(1)}
                              </span>
                            ) : null}
                          </div>
                        </Link>
                        </QuickContextMenu>
                        {canEditMonitoring && (
                          <button
                            onClick={() => handleToggleAlbumMonitored(album)}
                            disabled={albumMonitorPending.has(album.id)}
                            className="relative touch-target shrink-0 self-center min-w-[36px] min-h-[36px] flex items-center justify-center text-muted-foreground hover:text-foreground"
                            aria-label={`${album.monitored ? 'Unmonitor' : 'Monitor'} album: ${album.title}`}
                          >
                            {albumMonitorPending.has(album.id) ? (
                              <Loader2 className="h-4 w-4 animate-spin" />
                            ) : album.monitored ? (
                              <Eye className="h-4 w-4 text-primary" />
                            ) : (
                              <EyeOff className="h-4 w-4" />
                            )}
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      {canScheduleAlert && (
        <ScheduledAlertDialog open={showScheduleAlert} onOpenChange={setShowScheduleAlert} draft={alertDraft} />
      )}

      <RenamePreviewDialog
        open={showRenamePreview}
        onOpenChange={setShowRenamePreview}
        service="lidarr"
        mediaId={artist.id}
        mediaTitle={artist.artistName}
        instanceId={instance}
      />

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
            <DrawerTitle>Delete {artist.artistName}?</DrawerTitle>
            <DrawerDescription>
              This removes the artist from {sourceChipLabel({ source: 'lidarr', instanceId: instance ?? artist.instanceId })}. Optionally delete the files on disk too. This action cannot be undone.
            </DrawerDescription>
          </DrawerHeader>
          <div className="px-4">
            <label className="flex min-h-11 items-center gap-2 text-sm cursor-pointer">
              <Checkbox
                checked={deleteFiles}
                onCheckedChange={(checked) => setDeleteFiles(checked === true)}
              />
              Also delete all files from disk
            </label>
            <label className="flex min-h-11 items-center gap-2 text-sm cursor-pointer">
              <Checkbox
                checked={addExclusion}
                onCheckedChange={(checked) => setAddExclusion(checked === true)}
              />
              Add import-list exclusion
            </label>
          </div>
          <DrawerFooter>
            <Button variant="destructive" onClick={handleDelete} disabled={deleting} className="w-full">
              {deleting && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
              Delete Artist
            </Button>
            <DrawerClose asChild>
              <Button variant="outline" className="w-full">Cancel</Button>
            </DrawerClose>
          </DrawerFooter>
        </DrawerContent>
      </Drawer>

      <QualityProfileSheet
        service="lidarr"
        instanceId={instance}
        profileId={artist.qualityProfileId}
        profileName={qualityProfile?.name}
        open={showQualityProfile}
        onOpenChange={setShowQualityProfile}
      />
    </>
  );
}
