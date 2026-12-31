'use client';

import { useDeferredValue, useEffect, useState, useCallback, useMemo, useRef } from 'react';
import Link from '@/components/ui/app-link';
import { MediaGridSkeleton } from '@/components/ui/media-grid-skeleton';
import { useWindowVirtualizer } from '@tanstack/react-virtual';
import {
  ResponsiveMenu,
  ResponsiveMenuCheckboxItem,
  ResponsiveMenuLabel,
  ResponsiveMenuSeparator,
  ResponsiveMenuSortDirection,
} from '@/components/ui/responsive-menu';
import { MediaCard } from '@/components/media/media-card';
import { MediaOverviewItem } from '@/components/media/media-overview';
import { MediaTable } from '@/components/media/media-table';
import { ViewSelector } from '@/components/media/view-selector';
import { FieldToggles } from '@/components/media/field-toggles';
import { SearchBar } from '@/components/media/search-bar';
import { useLibraryFilterMenu } from '@/components/media/library-filter-menu';
import {
  ActiveFilterBar,
  FilterDot,
  filterButtonLabel,
  multiSelectFilters,
  searchFilter,
  type ActiveFilter,
} from '@/components/ui/active-filter-bar';
import { instanceName, withAppName } from '@/components/instance-filter';
import { PullToRefresh } from '@/components/ui/pull-to-refresh';
import { useRefreshAction } from '@/lib/hooks/use-refresh-action';
import { useToolbarHeight } from '@/lib/hooks/use-toolbar-height';
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip';
import { Filter, ArrowUpDown, Plus, RefreshCw, ListChecks, Eye, EyeOff, Search, Trash2, Pencil, FileText, FileEdit } from 'lucide-react';
import { useCan, useMe } from '@/components/permission-provider';
import { useUIStore } from '@/lib/store';
import { useBulkSelection } from '@/lib/use-bulk-selection';
import { BulkActionBar } from '@/components/media/bulk-action-bar';
import type { BulkEditChanges } from '@/components/media/bulk-edit-sheet';
import { getListViewState, setListViewState } from '@/lib/media-list-cache';
import { useQuery } from '@tanstack/react-query';
import { queryKeys } from '@/lib/query-keys';
import { jsonFetcher, ensureArray } from '@/lib/query-fetch';
import { isQueryOffline } from '@/lib/network-error';
import { bulkFanOut, itemsOnSucceededInstances, reportBulk, reportBulkMonitoring } from '@/lib/bulk-fan-out';
import { useUnionTags } from '@/lib/hooks/use-reference-data';
import { type ContextActionGroup } from '@/components/ui/quick-context-menu';
import { MediaDeleteConfirmDialog } from '@/components/media/media-delete-confirm-dialog';
import { RenamePreviewDialog } from '@/components/media/rename-preview-dialog';
import { arrEditHref, arrFilesHref } from '@/lib/arr-edit-href';
import {
  deriveMusicBaseRows,
  preparedItems,
  prepareMusicRows,
  searchPreparedRows,
  type MusicFilter,
  type MusicSortKey,
} from '@/lib/library-filtering';
import type { LidarrArtistListItem } from '@/types';
import type { MediaViewMode } from '@/lib/store';
import { PageTitle } from '@/components/layout/page-title';
import { useAnnounceResults } from '@/lib/announce';

// Stable empty reference so memo deps don't churn before the query resolves.
const EMPTY_ARTISTS: LidarrArtistListItem[] = [];

const FIELD_OPTIONS_BY_MODE: Record<MediaViewMode, { value: string; label: string }[]> = {
  posters: [
    { value: 'title', label: 'Name' },
    { value: 'rating', label: 'Rating' },
    { value: 'monitored', label: 'Monitored' },
  ],
  overview: [
    { value: 'title', label: 'Name' },
    { value: 'qualityProfile', label: 'Quality Profile' },
    { value: 'metadataProfile', label: 'Metadata Profile' },
    { value: 'rating', label: 'Rating' },
    { value: 'artistType', label: 'Artist Type' },
    { value: 'albumCount', label: 'Album Count' },
    { value: 'trackProgress', label: 'Track Progress' },
    { value: 'sizeOnDisk', label: 'Size on Disk' },
    { value: 'monitored', label: 'Monitored' },
    { value: 'genres', label: 'Genres' },
    { value: 'overview', label: 'Overview' },
    { value: 'images', label: 'Poster' },
  ],
  table: [
    { value: 'monitored', label: 'Monitored' },
    { value: 'title', label: 'Name' },
    { value: 'artistType', label: 'Artist Type' },
    { value: 'qualityProfile', label: 'Quality Profile' },
    { value: 'albumCount', label: 'Album Count' },
    { value: 'trackProgress', label: 'Track Progress' },
    { value: 'rating', label: 'Rating' },
    { value: 'sizeOnDisk', label: 'Size on Disk' },
  ],
};

const filterOptions = [
  { value: 'monitored', label: 'Monitored' },
  { value: 'unmonitored', label: 'Unmonitored' },
  { value: 'missing', label: 'Missing tracks' },
  { value: 'complete', label: 'Complete' },
  { value: 'continuing', label: 'Continuing' },
  { value: 'ended', label: 'Ended' },
] as const;

const sortOptions = [
  { value: 'sortName', label: 'Name' },
  { value: 'dateAdded', label: 'Added' },
  { value: 'albumCount', label: 'Album Count' },
  { value: 'trackCount', label: 'Track Count' },
  { value: 'sizeOnDisk', label: 'Size on Disk' },
  { value: 'rating', label: 'Rating' },
  { value: 'qualityProfile', label: 'Quality Profile' },
  { value: 'monitored', label: 'Monitored/Status' },
  { value: 'artistType', label: 'Artist Type' },
  { value: 'path', label: 'Path' },
] as const;

function getPosterColumns(width: number, posterSize: 'small' | 'medium' | 'large') {
  if (posterSize === 'small') {
    if (width >= 1280) return 8;
    if (width >= 1024) return 7;
    if (width >= 768) return 6;
    if (width >= 640) return 5;
    return 4;
  }

  if (posterSize === 'large') {
    if (width >= 1280) return 5;
    if (width >= 1024) return 4;
    if (width >= 768) return 3;
    return 2;
  }

  if (width >= 1280) return 6;
  if (width >= 1024) return 5;
  if (width >= 768) return 4;
  return 3;
}

function trackProgressLabel(artist: LidarrArtistListItem): string {
  const s = artist.statistics;
  if (!s) return '';
  return `${s.trackFileCount}/${s.totalTrackCount}`;
}

/**
 * Music library page (artist-centric). Mirrors the Movies page: client-side data
 * loading + cache, virtualized posters/overview/table views, sticky filter/sort
 * bar and debounced search.
 */
export default function MusicPage() {
  const { toolbarRef, toolbarStyle } = useToolbarHeight();
  const isAdmin = useMe()?.role === 'admin';
  const canAddMusic = useCan('music.add');
  const canMonitor = useCan('music.editMonitoring');
  const canTag = useCan('music.editTags');
  const canChangePath = useCan('music.changePath');
  const canEditArtist = canMonitor || canTag || canChangePath;
  const canDelete = useCan('music.delete');
  const canManageFiles = useCan('music.manageFiles');
  const canSearch = useCan('activity.manage');
  const canBulk = canMonitor || canTag || canDelete || canSearch || canChangePath || isAdmin;
  const {
    selectionMode, selectedKeys, count: selectedCount,
    toggle, selectMany, deselectMany, enter, exit,
  } = useBulkSelection();
  const {
    data: artistsData,
    isLoading: loading,
    isError,
    error,
    fetchStatus,
    refetch: refetchArtists,
  } = useQuery({
    queryKey: queryKeys.library('lidarr'),
    queryFn: jsonFetcher<LidarrArtistListItem[]>('/api/lidarr'),
    staleTime: 60_000, // matches the old media-list-cache TTL
    select: ensureArray,
  });
  const artists = artistsData ?? EMPTY_ARTISTS;
  const offline = isQueryOffline({ isError, error, fetchStatus, data: artistsData });
  // Quality-profile / metadata-profile / tag names are resolved per-instance server-side
  // (item.qualityProfileName, item.metadataProfileName, item.tagLabels). The bulk-tag picker
  // still needs the union of every connected instance's tags as suggestions.
  const instanceIds = useMemo(
    () => [...new Set(artists.map((a) => a.instanceId).filter((id): id is string => Boolean(id)))],
    [artists]
  );
  const tags = useUnionTags('lidarr', selectionMode ? instanceIds : []);
  const { refreshing, refresh } = useRefreshAction(refetchArtists);
  const [viewportWidth, setViewportWidth] = useState(1280);
  const [containerWidth, setContainerWidth] = useState(0);
  const [contentOffsetTop, setContentOffsetTop] = useState(0);
  const [deleteTarget, setDeleteTarget] = useState<LidarrArtistListItem | null>(null);
  const [renameTarget, setRenameTarget] = useState<{
    title: string;
    artistId: number;
    instanceId?: string;
  } | null>(null);
  const [deletingTarget, setDeletingTarget] = useState(false);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const hasRestoredSearchRef = useRef(false);

  const viewMode = useUIStore((s) => s.musicView);
  const setViewMode = useUIStore((s) => s.setMusicView);
  const posterSize = useUIStore((s) => s.musicPosterSize);
  const setPosterSize = useUIStore((s) => s.setMusicPosterSize);
  const sort = useUIStore((s) => s.musicSort);
  const setSort = useUIStore((s) => s.setMusicSort);
  const sortDir = useUIStore((s) => s.musicSortDirection);
  const setSortDir = useUIStore((s) => s.setMusicSortDirection);
  const filter = useUIStore((s) => s.musicFilter);
  const setFilter = useUIStore((s) => s.setMusicFilter);
  const instanceFilter = useUIStore((s) => s.musicInstanceFilter);
  const setInstanceFilter = useUIStore((s) => s.setMusicInstanceFilter);
  const facetFilter = useUIStore((s) => s.musicFacetFilter);
  const setFacetFilter = useUIStore((s) => s.setMusicFacetFilter);
  const savedFilters = useUIStore((s) => s.musicSavedFilters);
  const setSavedFilters = useUIStore((s) => s.setMusicSavedFilters);
  const visibleFieldsByMode = useUIStore((s) => s.musicVisibleFields);
  const setVisibleFieldsForMode = useUIStore((s) => s.setMusicVisibleFields);
  const search = useUIStore((s) => s.musicSearch);
  const setSearch = useUIStore((s) => s.setMusicSearch);
  const deferredSearch = useDeferredValue(search);

  const visibleFields = visibleFieldsByMode[viewMode];
  const setVisibleFields = useCallback(
    (fields: string[]) => setVisibleFieldsForMode(viewMode, fields),
    [viewMode, setVisibleFieldsForMode]
  );

  const persistViewState = useCallback((searchValue = search) => {
    setListViewState('music', { scrollY: 0, search: searchValue });
  }, [search]);

  useEffect(() => {
    if (hasRestoredSearchRef.current) return;
    hasRestoredSearchRef.current = true;

    const saved = getListViewState('music');
    if (!saved) return;
    if (!search && saved.search) setSearch(saved.search);
  }, [search, setSearch]);

  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth);
    onResize();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    const container = contentRef.current;
    if (!container) return;

    const measure = () => {
      const rect = container.getBoundingClientRect();
      setContainerWidth(rect.width);
      setContentOffsetTop(rect.top + window.scrollY);
    };
    measure();

    const observer = new ResizeObserver(measure);
    observer.observe(container);
    window.addEventListener('resize', measure);

    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [viewMode, posterSize, loading, artists.length, search, filter, facetFilter, instanceFilter]);

  useEffect(() => {
    persistViewState(search);
  }, [search, persistViewState]);

  const handleSearch = useCallback((v: string) => setSearch(v), [setSearch]);
  const handleNavigateToDetail = useCallback(() => {
    persistViewState(search);
  }, [persistViewState, search]);

  // Connected instances derived from the (already instance-tagged) list.
  const instances = useMemo(() => {
    const map = new Map<string, string>();
    for (const artist of artists) if (artist.instanceId) map.set(artist.instanceId, instanceName(artist.instanceLabel, 'lidarr') ?? artist.instanceId);
    return [...map].map(([id, label]) => ({ id, label }));
  }, [artists]);
  const multiInstance = instances.length > 1;
  const hrefForArtist = useCallback(
    (artist: LidarrArtistListItem) => (artist.instanceId ? `/music/${artist.id}?instance=${artist.instanceId}` : `/music/${artist.id}`),
    []
  );

  // Selection keys are composite so ids that repeat across instances stay distinct.
  const keyOf = useCallback((artist: LidarrArtistListItem) => `${artist.instanceId ?? ''}:${artist.id}`, []);
  const preparedRows = useMemo(() => prepareMusicRows(artists), [artists]);
  const artistByKey = useMemo(() => {
    const map = new Map<string, LidarrArtistListItem>();
    for (const row of preparedRows) map.set(row.key, row.item);
    return map;
  }, [preparedRows]);

  // Drop a stale instance filter if that instance is no longer connected.
  useEffect(() => {
    if (instanceFilter !== 'all' && !instances.some((i) => i.id === instanceFilter)) {
      setInstanceFilter('all');
    }
  }, [instances, instanceFilter, setInstanceFilter]);

  const baseRows = useMemo(() => deriveMusicBaseRows(preparedRows, {
    filter: filter as MusicFilter[],
    facets: facetFilter,
    instanceFilter,
    sort: sort as MusicSortKey,
    sortDir,
  }), [preparedRows, filter, facetFilter, instanceFilter, sort, sortDir]);

  const filtered = useMemo(
    () => preparedItems(searchPreparedRows(baseRows, deferredSearch)),
    [baseRows, deferredSearch],
  );
  useAnnounceResults(deferredSearch.trim() && !loading ? filtered.length : null);

  // ── Bulk selection ────────────────────────────────────────────────────────
  const allFilteredSelected = filtered.length > 0 && filtered.every((a) => selectedKeys.has(keyOf(a)));
  const toggleSelectAll = useCallback(() => {
    // Deselect only the filtered keys (not clear()) so any selection made under a
    // different filter is preserved — the mirror of selectMany(filtered) above.
    if (allFilteredSelected) deselectMany(filtered.map(keyOf));
    else selectMany(filtered.map(keyOf));
  }, [allFilteredSelected, deselectMany, selectMany, filtered, keyOf]);

  const selectedArtists = useMemo(() => {
    const selected: LidarrArtistListItem[] = [];
    for (const key of selectedKeys) {
      const item = artistByKey.get(key);
      if (item) selected.push(item);
    }
    return selected;
  }, [selectedKeys, artistByKey]);

  const fanOutItems = useCallback(async (
    items: LidarrArtistListItem[],
    run: (instanceId: string | undefined, ids: number[]) => Promise<Response>,
    opts?: Parameters<typeof bulkFanOut>[2],
  ) => {
    const groups = new Map<string | undefined, number[]>();
    for (const artist of items) {
      const list = groups.get(artist.instanceId) ?? [];
      list.push(artist.id);
      groups.set(artist.instanceId, list);
    }
    return bulkFanOut(groups, run, opts);
  }, []);

  const runMonitor = useCallback(async (items: LidarrArtistListItem[], monitored: boolean, leaveSelection = false) => {
    const { ok, fail, firstError } = await fanOutItems(items, (instanceId, ids) =>
      fetch(`/api/lidarr/editor${instanceId ? `?instanceId=${encodeURIComponent(instanceId)}` : ''}`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids, monitored }),
      }));
    reportBulkMonitoring(monitored, ok, fail, { noun: 'artist', pluralNoun: 'artists', reason: firstError });
    await refetchArtists();
    if (fail === 0 && leaveSelection) exit();
    return fail === 0;
  }, [fanOutItems, refetchArtists, exit]);

  const handleMonitor = useCallback(
    (monitored: boolean) => runMonitor(selectedArtists, monitored, true).then(() => undefined),
    [runMonitor, selectedArtists],
  );

  const handleApplyTags = useCallback(async (labels: string[], mode: 'add' | 'remove' | 'replace') => {
    const { ok, fail, firstError } = await fanOutItems(selectedArtists, (instanceId, ids) =>
      fetch(`/api/lidarr/editor${instanceId ? `?instanceId=${encodeURIComponent(instanceId)}` : ''}`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids, tags: labels, applyTags: mode }),
      }));
    reportBulk(
      mode === 'add' ? 'Tagged' : mode === 'remove' ? 'Untagged' : 'Replaced tags on',
      ok,
      fail,
      { noun: 'artist', pluralNoun: 'artists', reason: firstError }
    );
    await refetchArtists();
    if (fail === 0) exit();
  }, [fanOutItems, selectedArtists, refetchArtists, exit]);

  const runSearch = useCallback(async (items: LidarrArtistListItem[], leaveSelection = false) => {
    const { ok, fail, firstError } = await fanOutItems(items, (instanceId, ids) =>
      fetch(`/api/lidarr/command${instanceId ? `?instanceId=${encodeURIComponent(instanceId)}` : ''}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'ArtistSearch', artistIds: ids }),
      }));
    reportBulk('Searching', ok, fail, { noun: 'artist', pluralNoun: 'artists', reason: firstError });
    if (fail === 0 && leaveSelection) exit();
    return fail === 0;
  }, [fanOutItems, exit]);

  const handleBulkSearch = useCallback(
    () => runSearch(selectedArtists, true).then(() => undefined),
    [runSearch, selectedArtists],
  );

  const runDelete = useCallback(async (
    items: LidarrArtistListItem[],
    deleteFiles: boolean,
    addImportListExclusion: boolean,
    leaveSelection = false,
  ) => {
    const { ok, fail, firstError } = await fanOutItems(items, (instanceId, ids) =>
      fetch(`/api/lidarr/editor${instanceId ? `?instanceId=${encodeURIComponent(instanceId)}` : ''}`, {
        method: 'DELETE', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids, deleteFiles, addImportListExclusion }),
      }));
    reportBulk('Deleted', ok, fail, { noun: 'artist', pluralNoun: 'artists', reason: firstError });
    await refetchArtists();
    if (fail === 0 && leaveSelection) exit();
    return fail === 0;
  }, [fanOutItems, refetchArtists, exit]);

  const handleDelete = useCallback(
    (deleteFiles: boolean, addImportListExclusion: boolean) =>
      runDelete(selectedArtists, deleteFiles, addImportListExclusion, true).then(() => undefined),
    [runDelete, selectedArtists],
  );

  // "More" sheet. Profile ids and root folders are per-instance, so the sheet offers
  // those pickers only when every selected item is on one instance (null = mixed).
  const selectedInstance = useMemo(() => {
    const ids = new Set(selectedArtists.map((item) => item.instanceId));
    return ids.size === 1 ? [...ids][0] : null;
  }, [selectedArtists]);

  const handleBulkEdit = useCallback(async (changes: BulkEditChanges) => {
    const { ok, fail, firstError, failedInstanceIds } = await fanOutItems(selectedArtists, (instanceId, ids) =>
      fetch(`/api/lidarr/editor${instanceId ? `?instanceId=${encodeURIComponent(instanceId)}` : ''}`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids, ...changes }),
      }));
    reportBulk('Updated', ok, fail, { noun: 'artist', pluralNoun: 'artists', reason: firstError });
    await refetchArtists();
    if (fail === 0) exit();
    // Partial failure: the sheet stays open with only the failed instances' items selected.
    else deselectMany(itemsOnSucceededInstances(selectedArtists, failedInstanceIds).map(keyOf));
    return fail === 0;
  }, [fanOutItems, selectedArtists, refetchArtists, exit, deselectMany, keyOf]);

  const handleOrganize = useCallback(async () => {
    const { ok, fail, firstError, failedInstanceIds } = await fanOutItems(selectedArtists, (instanceId, ids) =>
      fetch(`/api/lidarr/command${instanceId ? `?instanceId=${encodeURIComponent(instanceId)}` : ''}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'RenameArtist', artistIds: ids }),
      }));
    reportBulk('Organizing', ok, fail, { noun: 'artist', pluralNoun: 'artists', reason: firstError });
    if (fail === 0) exit();
    // Partial failure: the sheet stays open with only the failed instances' items selected.
    else deselectMany(itemsOnSucceededInstances(selectedArtists, failedInstanceIds).map(keyOf));
    return fail === 0;
  }, [fanOutItems, selectedArtists, exit, deselectMany, keyOf]);

  const confirmSingleDelete = useCallback(async (deleteFiles: boolean, addImportListExclusion: boolean) => {
    if (!deleteTarget || deletingTarget) return;
    setDeletingTarget(true);
    try {
      if (await runDelete([deleteTarget], deleteFiles, addImportListExclusion)) setDeleteTarget(null);
    } finally {
      setDeletingTarget(false);
    }
  }, [deleteTarget, deletingTarget, runDelete]);

  const buildContextActions = useCallback((item: LidarrArtistListItem): ContextActionGroup[] => {
      const key = keyOf(item);
      return [
        {
          id: 'navigation',
          actions: [
            { id: 'open', label: 'Open details', href: hrefForArtist(item), onNavigate: handleNavigateToDetail },
            ...(canEditArtist
              ? [{
                  id: 'edit',
                  label: 'Edit',
                  icon: <Pencil className="h-4 w-4" />,
                  href: arrEditHref('music', item.id, item.instanceId),
                }]
              : []),
          ],
        },
        {
          id: 'actions',
          actions: [
            ...(canMonitor
              ? [{
                  id: 'monitor',
                  label: item.monitored ? 'Unmonitor' : 'Monitor',
                  icon: item.monitored ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />,
                  onSelect: () => { void runMonitor([item], !item.monitored); },
                }]
              : []),
            ...(canSearch
              ? [{
                  id: 'search',
                  label: 'Automatic search',
                  icon: <Search className="h-4 w-4" />,
                  onSelect: () => { void runSearch([item]); },
                }]
              : []),
            ...(canEditArtist
              ? [{
                  id: 'files',
                  label: 'Files',
                  icon: <FileText className="h-4 w-4" />,
                  href: arrFilesHref('music', item.id, item.instanceId),
                }]
              : []),
            ...(canSearch && canManageFiles
              ? [{
                  id: 'rename',
                  label: 'Preview rename…',
                  icon: <FileEdit className="h-4 w-4" />,
                  onSelect: () => {
                    setRenameTarget({
                      title: item.artistName,
                      artistId: item.id,
                      instanceId: item.instanceId,
                    });
                  },
                }]
              : []),
            ...(canBulk
              ? [{
                  id: 'select',
                  label: 'Select',
                  icon: <ListChecks className="h-4 w-4" />,
                  onSelect: () => { enter(); toggle(key); },
                }]
              : []),
            ...(canDelete
              ? [{
                  id: 'delete',
                  label: 'Delete artist',
                  icon: <Trash2 className="h-4 w-4" />,
                  onSelect: () => setDeleteTarget(item),
                  destructive: true,
                }]
              : []),
          ],
        },
      ];
  }, [
    keyOf,
    hrefForArtist,
    handleNavigateToDetail,
    canEditArtist,
    canMonitor,
    canSearch,
    canBulk,
    canDelete,
    canManageFiles,
    runMonitor,
    runSearch,
    enter,
    toggle,
  ]);

  const contextActionsForArtist = useCallback(
    (item: LidarrArtistListItem) => buildContextActions(item),
    [buildContextActions],
  );

  const contextActionsForTableRow = useCallback((row: { id: number; instanceId?: string }) => {
    const artist = artistByKey.get(`${row.instanceId ?? ''}:${row.id}`);
    return artist ? buildContextActions(artist) : [];
  }, [artistByKey, buildContextActions]);

  const effectiveView = viewMode === 'table' ? 'table' : viewMode;
  const useVirtualization = !loading && filtered.length > 0;

  const posterGridClass = posterSize === 'small'
    ? 'grid grid-cols-4 sm:grid-cols-5 md:grid-cols-6 lg:grid-cols-7 xl:grid-cols-8 gap-2'
    : posterSize === 'large'
      ? 'grid grid-cols-2 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3'
      : 'grid grid-cols-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3';

  const posterColumns = getPosterColumns(viewportWidth, posterSize);
  const posterGap = posterSize === 'small' ? 8 : 12;
  const posterRowHeight = useMemo(() => {
    if (containerWidth <= 0) {
      if (posterSize === 'small') return 148;
      if (posterSize === 'large') return 264;
      return 216;
    }

    const cardWidth = Math.max(1, (containerWidth - posterGap * (posterColumns - 1)) / posterColumns);
    return cardWidth * 1.5 + posterGap;
  }, [containerWidth, posterColumns, posterGap, posterSize]);

  const posterRowCount = Math.ceil(filtered.length / posterColumns);
  const posterVirtualizer = useWindowVirtualizer({
    count: posterRowCount,
    estimateSize: () => posterRowHeight,
    enabled: useVirtualization && effectiveView === 'posters',
    overscan: 2,
    scrollMargin: contentOffsetTop,
  });

  const overviewRowHeight = useMemo(() => {
    let base = posterSize === 'small' ? 92 : posterSize === 'large' ? 168 : 124;
    if (visibleFields.includes('overview')) base += 24;
    if (!visibleFields.includes('images')) base -= 20;
    return base;
  }, [posterSize, visibleFields]);

  const overviewVirtualizer = useWindowVirtualizer({
    count: filtered.length,
    estimateSize: () => overviewRowHeight,
    enabled: useVirtualization && effectiveView === 'overview',
    overscan: 6,
    scrollMargin: contentOffsetTop,
  });

  const tableRows = useMemo(() => (
    effectiveView === 'table' ? filtered.map((artist) => ({
      id: artist.id,
      title: artist.artistName,
      year: 0,
      href: hrefForArtist(artist),
      instanceId: artist.instanceId,
      instanceLabel: multiInstance ? instanceName(artist.instanceLabel, 'lidarr') : undefined,
      monitored: artist.monitored,
      hasFile: !!artist.statistics && artist.statistics.totalTrackCount > 0
        && artist.statistics.trackFileCount >= artist.statistics.totalTrackCount,
      status: artist.status,
      images: artist.images,
      qualityProfile: artist.qualityProfileName,
      rating: artist.ratings?.value,
      sizeOnDisk: artist.statistics?.sizeOnDisk,
      artistType: artist.artistType,
      albumCount: artist.statistics?.albumCount,
      trackProgress: trackProgressLabel(artist),
    })) : []
  ), [effectiveView, filtered, multiInstance, hrefForArtist]);

  // Table headers sort through the same store state as the toolbar dropdown:
  // picking the active key toggles direction; a new key gets its natural default.
  const handleHeaderSort = useCallback((key: string) => {
    if (sort === key) {
      setSortDir(sortDir === 'asc' ? 'desc' : 'asc');
    } else {
      setSort(key as typeof sort);
      const alphabetic = ['sortName', 'qualityProfile', 'artistType', 'path'];
      setSortDir(alphabetic.includes(key) ? 'asc' : 'desc');
    }
  }, [sort, sortDir, setSort, setSortDir]);

  const filterMenu = useLibraryFilterMenu({
    items: artists,
    status: filter,
    setStatus: setFilter,
    facets: facetFilter,
    setFacets: setFacetFilter,
    instance: instanceFilter,
    setInstance: setInstanceFilter,
    watch: 'all',
    saved: savedFilters,
    updateSaved: (update) => setSavedFilters(update(useUIStore.getState().musicSavedFilters)),
  });
  // The filter menu's choices, named so a filtered library is never mistaken
  // for the whole one. The search box is a filter too, but shows itself.
  const menuFilters: ActiveFilter[] = [
    ...multiSelectFilters(filter, filterOptions, setFilter),
    ...filterMenu.facetChips,
    ...(instanceFilter !== 'all'
      ? [{
        id: 'instance',
        label: withAppName(instances.find((i) => i.id === instanceFilter)?.label ?? 'Instance', 'lidarr'),
        onRemove: () => setInstanceFilter('all'),
      }]
      : []),
  ];
  const activeFilters = [...menuFilters, ...searchFilter(search, () => setSearch(''))];
  const clearFilters = () => {
    filterMenu.clearMenuFilters();
    setSearch('');
  };
  const activeSortLabel = sortOptions.find((o) => o.value === sort)?.label ?? 'Name';

  function renderOverviewItem(artist: LidarrArtistListItem, fields: string[], globalIndex?: number) {
    return (
      <MediaOverviewItem
        key={`${artist.instanceId ?? ''}:${artist.id}`}
        title={artist.artistName}
        year={0}
        images={artist.images}
        href={hrefForArtist(artist)}
        type="artist"
        monitored={artist.monitored}
        status={artist.status}
        visibleFields={fields}
        posterSize={posterSize}
        qualityProfile={artist.qualityProfileName}
        metadataProfile={artist.metadataProfileName}
        artistType={artist.artistType}
        albumCount={artist.statistics?.albumCount}
        trackProgress={trackProgressLabel(artist)}
        overview={artist.overview}
        rating={artist.ratings?.value}
        sizeOnDisk={artist.statistics?.sizeOnDisk}
        genres={artist.genres}
        instanceLabel={multiInstance ? instanceName(artist.instanceLabel, 'lidarr') : undefined}
        onNavigate={handleNavigateToDetail}
        imagePriority={globalIndex !== undefined && globalIndex < 6}
        selectable={selectionMode}
        selected={selectedKeys.has(keyOf(artist))}
        onToggleSelect={() => toggle(keyOf(artist))}
        contextActionGroups={contextActionsForArtist(artist)}
      />
    );
  }

  return (
    <div className="space-y-3 animate-content-in" style={toolbarStyle}>
      <PullToRefresh onRefresh={() => refetchArtists()} disabled={selectionMode} />
      <PageTitle>Music</PageTitle>
      <div ref={toolbarRef} className="page-toolbar page-toolbar-flush [--flush-pb:0.5rem] app-chrome-bar bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/80 space-y-2">
        {/* Phones: 4px wider, with the 4px as padding, so the last button's
            44px tap area isn't clipped by the scrolling row and the button
            still lines up with the search field below. */}
        <div className="flex items-center md:gap-2 w-full max-md:w-[calc(100%+0.25rem)] max-md:pr-1 overflow-x-auto scrollbar-hide">
          <ResponsiveMenu
            title="Filter"
            titleInDropdown
            open={filterMenu.menuOpen}
            onOpenChange={filterMenu.setMenuOpen}
            contentClassName="w-60"
            trigger={(
              <button
                className="relative p-2 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg hover:bg-accent active:bg-accent/80 transition-colors"
                aria-label={filterButtonLabel(
                  `Filter: ${menuFilters.map((f) => f.label).join(', ') || 'All'}`,
                  menuFilters.length > 0,
                )}
              >
                <Filter className="h-5 w-5" />
                <FilterDot active={menuFilters.length > 0} />
              </button>
            )}
          >
            {filterMenu.savedSection}
            <ResponsiveMenuCheckboxItem
              checked={filter.length === 0}
              onCheckedChange={() => setFilter([])}
            >
              All
            </ResponsiveMenuCheckboxItem>
            {filterOptions.map((opt) => (
              <ResponsiveMenuCheckboxItem
                key={opt.value}
                checked={filter.includes(opt.value)}
                onCheckedChange={() => setFilter(
                  filter.includes(opt.value)
                    ? filter.filter((f) => f !== opt.value)
                    : [...filter, opt.value]
                )}
              >
                {opt.label}
              </ResponsiveMenuCheckboxItem>
            ))}
            {multiInstance && (
              <>
                <ResponsiveMenuSeparator />
                <ResponsiveMenuLabel>Instance</ResponsiveMenuLabel>
                <ResponsiveMenuCheckboxItem
                  checked={instanceFilter === 'all'}
                  onCheckedChange={() => setInstanceFilter('all')}
                >
                  All instances
                </ResponsiveMenuCheckboxItem>
                {instances.map((inst) => (
                  <ResponsiveMenuCheckboxItem
                    key={inst.id}
                    checked={instanceFilter === inst.id}
                    onCheckedChange={() => setInstanceFilter(inst.id)}
                  >
                    {inst.label}
                  </ResponsiveMenuCheckboxItem>
                ))}
              </>
            )}
            {filterMenu.facetGroups}
          </ResponsiveMenu>

          <ResponsiveMenu
            title="Sort by"
            titleInDropdown
            closeOnPick
            contentClassName="w-52"
            trigger={(
              <button
                className="p-2 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg hover:bg-accent active:bg-accent/80 transition-colors"
                aria-label={`Sort: ${activeSortLabel} ${sortDir === 'asc' ? 'Ascending' : 'Descending'}`}
              >
                <ArrowUpDown className="h-5 w-5" />
              </button>
            )}
          >
            <ResponsiveMenuSortDirection value={sortDir} onChange={setSortDir} />
            {sortOptions.map((opt) => (
              <ResponsiveMenuCheckboxItem
                key={opt.value}
                checked={sort === opt.value}
                onCheckedChange={() => setSort(opt.value)}
              >
                {opt.label}
              </ResponsiveMenuCheckboxItem>
            ))}
          </ResponsiveMenu>

          <ViewSelector value={viewMode} onChange={setViewMode} />
          <FieldToggles
            available={FIELD_OPTIONS_BY_MODE[viewMode]}
            selected={visibleFields}
            onChange={setVisibleFields}
            posterSize={viewMode !== 'table' ? posterSize : undefined}
            onPosterSizeChange={viewMode !== 'table' ? setPosterSize : undefined}
          />

          <div className="flex-1" />

          {canBulk && (
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  onClick={() => (selectionMode ? exit() : enter())}
                  className={`p-2 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg transition-colors ${
                    selectionMode ? 'bg-primary text-primary-foreground' : 'hover:bg-accent active:bg-accent/80'
                  }`}
                  aria-label={selectionMode ? 'Exit selection' : 'Select artists'}
                  aria-pressed={selectionMode}
                >
                  <ListChecks className="h-5 w-5" />
                </button>
              </TooltipTrigger>
              <TooltipContent>{selectionMode ? 'Exit selection' : 'Select'}</TooltipContent>
            </Tooltip>
          )}

          {/* With Select and Add the row needs a 367px screen (354px of buttons in
              a row 12px narrower than the screen); below that it has no room for
              this, and pull to refresh does the same. */}
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                onClick={refresh}
                disabled={refreshing}
                className="max-[367px]:hidden p-2 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg hover:bg-accent active:bg-accent/80 transition-colors disabled:opacity-60 disabled:cursor-default"
                aria-label="Refresh Music"
              >
                <RefreshCw className={`h-5 w-5 ${refreshing ? 'animate-spin' : ''}`} />
              </button>
            </TooltipTrigger>
            <TooltipContent>Refresh Music</TooltipContent>
          </Tooltip>

          {canAddMusic && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Link
                  href="/music/add"
                  className="relative touch-target touch-target-center ml-1 max-[367px]:ml-0 md:ml-0 md:p-2 md:min-h-[44px] md:min-w-[44px] p-1 min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 active:bg-primary/80 transition-colors"
                  aria-label="Add Artist"
                >
                  <Plus className="md:h-5 md:w-5 h-6 w-6" />
                </Link>
              </TooltipTrigger>
              <TooltipContent>Add Artist</TooltipContent>
            </Tooltip>
          )}
        </div>

        <SearchBar value={search} onChange={handleSearch} placeholder="Search artists…" historyKey="music" debounceMs={250} />
      </div>
      {/* Below the sticky toolbar, so it can't push over sticky table headers;
          the filter button's dot stays in view. */}
      <ActiveFilterBar filters={activeFilters} onClearAll={clearFilters} />

      {(() => {
        if (loading && artists.length === 0) {
          return <MediaGridSkeleton gridClassName={posterGridClass} />;
        }

        if (filtered.length === 0) {
          // Distinguish a fetch failure (nothing cached) from a genuinely empty
          // library — the former offers Retry, not "add a connection". Offline,
          // a first load pauses instead of failing, so it has no error.
          if ((isError || offline) && artists.length === 0) {
            return (
              <div className="text-center py-12 text-muted-foreground">
                <p>{offline ? "You're offline" : "Couldn't load your library — check the connection."}</p>
                <button
                  onClick={() => void refetchArtists()}
                  className="mt-3 inline-flex items-center justify-center rounded-lg border border-border px-3 py-1.5 text-sm hover:bg-accent active:bg-accent/80 transition-colors"
                >
                  Retry
                </button>
              </div>
            );
          }
          return (
            <div className="text-center py-12 text-muted-foreground">
              {artists.length === 0
                ? 'No artists yet. They come from Lidarr, connected in Settings.'
                : 'No artists match your filters.'}
            </div>
          );
        }

        if (effectiveView === 'posters') {
          const virtualRows = posterVirtualizer.getVirtualItems();
          const firstRow = virtualRows[0];
          const lastRow = virtualRows[virtualRows.length - 1];
          const startIndex = (firstRow?.index ?? 0) * posterColumns;
          const endIndex = Math.min(filtered.length, ((lastRow?.index ?? 0) + 1) * posterColumns);
          const visibleArtists = filtered.slice(startIndex, endIndex);
          const topSpacerHeight = firstRow ? Math.max(0, firstRow.start - contentOffsetTop) : 0;
          const bottomSpacerHeight = lastRow
            ? Math.max(0, posterVirtualizer.getTotalSize() - (lastRow.end - contentOffsetTop))
            : 0;

          return (
            <div ref={contentRef}>
              {topSpacerHeight > 0 && <div style={{ height: topSpacerHeight }} />}
              <div className={posterGridClass}>
                {visibleArtists.map((artist, i) => (
                  <MediaCard
                    key={`${artist.instanceId ?? ''}:${artist.id}`}
                    title={artist.artistName}
                    year={0}
                    images={artist.images}
                    hasFile={!!artist.statistics && artist.statistics.totalTrackCount > 0
                      && artist.statistics.trackFileCount >= artist.statistics.totalTrackCount}
                    monitored={artist.monitored}
                    type="artist"
                    href={hrefForArtist(artist)}
                    visibleFields={visibleFields}
                    rating={artist.ratings?.value}
                    instanceLabel={multiInstance ? instanceName(artist.instanceLabel, 'lidarr') : undefined}
                    onNavigate={handleNavigateToDetail}
                    imagePriority={startIndex + i < Math.min(posterColumns * 2, 4)}
                    selectable={selectionMode}
                    selected={selectedKeys.has(keyOf(artist))}
                    onToggleSelect={() => toggle(keyOf(artist))}
                    contextActionGroups={contextActionsForArtist(artist)}
                  />
                ))}
              </div>
              {bottomSpacerHeight > 0 && <div style={{ height: bottomSpacerHeight }} />}
            </div>
          );
        }

        if (effectiveView === 'overview') {
          const virtualRows = overviewVirtualizer.getVirtualItems();
          const firstRow = virtualRows[0];
          const lastRow = virtualRows[virtualRows.length - 1];
          const startIndex = firstRow?.index ?? 0;
          const endIndex = (lastRow?.index ?? 0) + 1;
          const visibleArtists = filtered.slice(startIndex, endIndex);
          const topSpacerHeight = firstRow ? Math.max(0, firstRow.start - contentOffsetTop) : 0;
          const bottomSpacerHeight = lastRow
            ? Math.max(0, overviewVirtualizer.getTotalSize() - (lastRow.end - contentOffsetTop))
            : 0;

          return (
            <div ref={contentRef} className="space-y-2">
              {topSpacerHeight > 0 && <div style={{ height: topSpacerHeight }} />}
              {visibleArtists.map((artist, i) => renderOverviewItem(artist, visibleFields, startIndex + i))}
              {bottomSpacerHeight > 0 && <div style={{ height: bottomSpacerHeight }} />}
            </div>
          );
        }

        return (
          <div ref={contentRef}>
            <MediaTable
              type="artist"
              visibleFields={visibleFields}
              rows={tableRows}
              onNavigate={handleNavigateToDetail}
              selectable={selectionMode}
              selectedKeys={selectedKeys}
              onToggleSelect={(row) => toggle(`${row.instanceId ?? ''}:${row.id}`)}
              getContextActionGroups={contextActionsForTableRow}
              sortKey={sort}
              sortDir={sortDir}
              onSort={handleHeaderSort}
              sortKeys={{
                title: 'sortName',
                qualityProfile: 'qualityProfile',
                sizeOnDisk: 'sizeOnDisk',
                monitored: 'monitored',
                rating: 'rating',
                artistType: 'artistType',
                albumCount: 'albumCount',
                trackProgress: 'trackCount',
              }}
              resetPageKey={`${search}|${filter.join(',')}|${JSON.stringify(facetFilter)}|${instanceFilter}|${sort}|${sortDir}`}
            />
          </div>
        );
      })()}

      {filterMenu.dialogs}

      <RenamePreviewDialog
        open={renameTarget !== null}
        onOpenChange={(open) => { if (!open) setRenameTarget(null); }}
        service="lidarr"
        mediaId={renameTarget?.artistId ?? 0}
        mediaTitle={renameTarget?.title ?? ''}
        instanceId={renameTarget?.instanceId}
      />

      <MediaDeleteConfirmDialog
        key={deleteTarget ? keyOf(deleteTarget) : 'no-delete-target'}
        open={deleteTarget !== null}
        onOpenChange={(open) => { if (!open && !deletingTarget) setDeleteTarget(null); }}
        title={`Delete “${deleteTarget?.artistName ?? ''}”?`}
        description={`This removes the artist from its connected service.`}
        showImportListExclusion
        busy={deletingTarget}
        onConfirm={confirmSingleDelete}
      />

      {selectionMode && (
        <BulkActionBar
          count={selectedCount}
          hiddenCount={selectedArtists.length - filtered.filter((item) => selectedKeys.has(keyOf(item))).length}
          allSelected={allFilteredSelected}
          onToggleSelectAll={toggleSelectAll}
          onCancel={exit}
          canMonitor={canMonitor}
          canTag={canTag}
          canSearch={canSearch}
          canDelete={canDelete}
          tags={tags}
          onMonitor={handleMonitor}
          onApplyTags={handleApplyTags}
          onSearch={handleBulkSearch}
          onDelete={handleDelete}
          importListExclusionOption
          itemNoun="artist"
          bulkEdit={{
            service: 'lidarr',
            instanceId: selectedInstance,
            isAdmin,
            canChangePath,
            canOrganize: canSearch && canManageFiles,
            onApply: handleBulkEdit,
            onOrganize: handleOrganize,
          }}
        />
      )}
    </div>
  );
}
