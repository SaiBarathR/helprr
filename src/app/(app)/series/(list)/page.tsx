'use client';

import { useDeferredValue, useEffect, useState, useCallback, useMemo, useRef } from 'react';
import Link from '@/components/ui/app-link';
import { MediaGridSkeleton } from '@/components/ui/media-grid-skeleton';
import { useWindowVirtualizer } from '@tanstack/react-virtual';
import { MediaCard } from '@/components/media/media-card';
import { MediaOverviewItem } from '@/components/media/media-overview';
import { MediaTable } from '@/components/media/media-table';
import { ViewSelector } from '@/components/media/view-selector';
import { FieldToggles } from '@/components/media/field-toggles';
import { SearchBar } from '@/components/media/search-bar';
import { useLibraryFilterMenu } from '@/components/media/library-filter-menu';
import { toast } from 'sonner';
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
import {
  ResponsiveMenu,
  ResponsiveMenuActionItem,
  ResponsiveMenuCheckboxItem,
  ResponsiveMenuLabel,
  ResponsiveMenuSeparator,
  ResponsiveMenuSortDirection,
} from '@/components/ui/responsive-menu';
import { useRefreshAction } from '@/lib/hooks/use-refresh-action';
import { useIsMobile } from '@/hooks/use-is-mobile';
import { LibraryCommandsMenu } from '@/components/media/library-commands-menu';
import { useToolbarHeight } from '@/lib/hooks/use-toolbar-height';
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip';
import { Filter, ArrowUpDown, Plus, RefreshCw, ListChecks, Eye, EyeOff, Search, Trash2, Pencil, FileStack, FileEdit } from 'lucide-react';
import { useCan, useMe, hasCapability } from '@/components/permission-provider';
import { useWatchLookup, useWatchMapReady, useWatchStatus } from '@/components/jellyfin/watch-status-provider';
import { useUIStore } from '@/lib/store';
import { matchesWatchFilter } from '@/lib/watch-status-filter';
import { useBulkSelection } from '@/lib/use-bulk-selection';
import { BulkActionBar } from '@/components/media/bulk-action-bar';
import type { BulkEditChanges } from '@/components/media/bulk-edit-sheet';
import { sendSeriesBulkEdit } from '@/lib/series-monitor';
import { getListViewState, setListViewState } from '@/lib/media-list-cache';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { invalidateAfterLibraryRemove } from '@/lib/query-invalidation';
import { queryKeys } from '@/lib/query-keys';
import { jsonFetcher, ensureArray } from '@/lib/query-fetch';
import { isQueryOffline } from '@/lib/network-error';
import { bulkFanOut, itemsOnSucceededInstances, parseSeriesSearchTallies, reportBulk, reportBulkMonitoring } from '@/lib/bulk-fan-out';
import { useUnionTags } from '@/lib/hooks/use-reference-data';
import { type ContextActionGroup } from '@/components/ui/quick-context-menu';
import { MediaDeleteConfirmDialog } from '@/components/media/media-delete-confirm-dialog';
import { RenamePreviewDialog } from '@/components/media/rename-preview-dialog';
import { arrEditHref, arrManageHref } from '@/lib/arr-edit-href';
import { buildMarkWatchedContextAction } from '@/lib/mark-watched-context-action';
import {
  deriveSeriesBaseRows,
  preparedItems,
  prepareSeriesRows,
  searchPreparedRows,
  type SeriesFilter,
  type SeriesSortKey,
} from '@/lib/library-filtering';
import type { SonarrSeriesListItem } from '@/types';

import type { MediaViewMode } from '@/lib/store';
import { PageTitle } from '@/components/layout/page-title';
import { LeavingSoonShelf } from '@/components/leaving-soon/leaving-soon-shelf';
import { useAnnounceResults } from '@/lib/announce';

// Stable empty reference so memo deps don't churn before the query resolves.
const EMPTY_SERIES: SonarrSeriesListItem[] = [];

const FIELD_OPTIONS_BY_MODE: Record<MediaViewMode, { value: string; label: string }[]> = {
  posters: [
    { value: 'title', label: 'Title' },
    { value: 'year', label: 'Year' },
    { value: 'rating', label: 'Rating' },
    { value: 'monitored', label: 'Monitored' },
    { value: 'watchStatus', label: 'Watch Status' },
  ],
  overview: [
    { value: 'title', label: 'Title' },
    { value: 'qualityProfile', label: 'Quality Profile' },
    { value: 'rating', label: 'Rating' },
    { value: 'network', label: 'Network' },
    { value: 'sizeOnDisk', label: 'Size on Disk' },
    { value: 'runtime', label: 'Runtime' },
    { value: 'monitored', label: 'Monitored' },
    { value: 'year', label: 'Year' },
    { value: 'episodeProgress', label: 'Episode Progress' },
    { value: 'watchStatus', label: 'Watch Status' },
    { value: 'genres', label: 'Genres' },
    { value: 'overview', label: 'Overview' },
    { value: 'images', label: 'Poster' },
  ],
  table: [
    { value: 'monitored', label: 'Monitored' },
    { value: 'title', label: 'Title' },
    { value: 'year', label: 'Year' },
    { value: 'qualityProfile', label: 'Quality Profile' },
    { value: 'network', label: 'Network' },
    { value: 'episodeProgress', label: 'Episode Progress' },
    { value: 'rating', label: 'Rating' },
    { value: 'watchStatus', label: 'Watch Status' },
    { value: 'sizeOnDisk', label: 'Size on Disk' },
  ],
};

const filterOptions = [
  { value: 'monitored', label: 'Monitored' },
  { value: 'unmonitored', label: 'Unmonitored' },
  { value: 'continuing', label: 'Continuing' },
  { value: 'ended', label: 'Ended' },
  { value: 'missing', label: 'Missing' },
  { value: 'upcoming', label: 'Upcoming' },
  { value: 'cutoffUnmet', label: 'Cutoff Unmet' },
] as const;

const sortOptions = [
  { value: 'title', label: 'Title' },
  { value: 'year', label: 'Year' },
  { value: 'dateAdded', label: 'Added' },
  { value: 'rating', label: 'Rating' },
  { value: 'sizeOnDisk', label: 'Size on Disk' },
  { value: 'nextAiring', label: 'Next Airing' },
  { value: 'previousAiring', label: 'Previous Airing' },
  { value: 'network', label: 'Network' },
  { value: 'runtime', label: 'Runtime' },
  { value: 'qualityProfile', label: 'Quality Profile' },
  { value: 'monitored', label: 'Monitored/Status' },
  { value: 'originalLanguage', label: 'Original Language' },
  { value: 'seasons', label: 'Seasons' },
  { value: 'episodes', label: 'Episodes' },
  { value: 'episodeCount', label: 'Episode Count' },
  { value: 'path', label: 'Path' },
  { value: 'tags', label: 'Tags' },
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

/**
 * Render the Sonarr series management page with client-side search, filtering, sorting, view selection, and field visibility controls.
 *
 * Fetches series, quality profiles, and tags on mount, and provides posters, overview, and table presentations with responsive behavior and skeleton loading states.
 *
 * @returns The page's JSX element that displays and manages Sonarr series.
 */
export default function SeriesPage() {
  const { toolbarRef, toolbarStyle } = useToolbarHeight();
  const me = useMe();
  const isAdmin = me?.role === 'admin';
  // An admin's toolbar row also holds the ⋯ menu, so it makes room: below md
  // Refresh folds into the menu, and below 367px so does Select (the selection
  // bar has its own Cancel). The buttons hide at the same widths in CSS, where
  // max-md is width < 768px and max-[367px] is width < 367px.
  const belowMd = useIsMobile(767.98);
  const below367 = useIsMobile(366.98);
  const canFilterByWatchStatus = me?.jellyfinLinked === true && hasCapability(me, 'jellyfin.view');
  const watchLookup = useWatchLookup(canFilterByWatchStatus);
  const watchMapReady = useWatchMapReady(canFilterByWatchStatus);
  // Members can't add directly to Sonarr — they request via Seerr from a detail page.
  const canAddSeries = useCan('series.add');
  const canMonitor = useCan('series.editMonitoring');
  const canTag = useCan('series.editTags');
  const canChangePath = useCan('series.changePath');
  const canEditSeries = canMonitor || canTag || canChangePath;
  const canManageFiles = useCan('series.manageFiles');
  const canDelete = useCan('series.delete');
  const canSearch = useCan('activity.manage');
  const { setWatched, canWrite: canSetWatched, isWriting: isWritingWatched } = useWatchStatus();
  const canBulk = canMonitor || canTag || canDelete || canSearch || canChangePath || isAdmin;
  const {
    selectionMode, selectedKeys, count: selectedCount,
    toggle, selectMany, deselectMany, enter, exit,
  } = useBulkSelection();
  const queryClient = useQueryClient();
  const {
    data: seriesData,
    isLoading: loading,
    isError,
    error,
    fetchStatus,
    refetch: refetchSeries,
  } = useQuery({
    queryKey: queryKeys.library('sonarr'),
    queryFn: jsonFetcher<SonarrSeriesListItem[]>('/api/sonarr'),
    staleTime: 60_000, // matches the old media-list-cache TTL
    select: ensureArray,
  });
  const series = seriesData ?? EMPTY_SERIES;
  const offline = isQueryOffline({ isError, error, fetchStatus, data: seriesData });
  // Quality-profile / tag names are resolved per-instance server-side (item.qualityProfileName,
  // item.tagLabels). The bulk-tag picker still needs the union of every connected instance's
  // tags as suggestions, so fetch those per instance and merge — but only once selection mode
  // is active (the picker's only consumer), not on every list load.
  const instanceIds = useMemo(
    () => [...new Set(series.map((s) => s.instanceId).filter((id): id is string => Boolean(id)))],
    [series]
  );
  const tags = useUnionTags('sonarr', selectionMode ? instanceIds : []);
  const { refreshing, refresh } = useRefreshAction(refetchSeries);
  const [viewportWidth, setViewportWidth] = useState(1280);
  const [containerWidth, setContainerWidth] = useState(0);
  const [contentOffsetTop, setContentOffsetTop] = useState(0);
  const [deleteTarget, setDeleteTarget] = useState<SonarrSeriesListItem | null>(null);
  const [renameTarget, setRenameTarget] = useState<{
    title: string;
    seriesId: number;
    instanceId?: string;
  } | null>(null);
  const [deletingTarget, setDeletingTarget] = useState(false);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const hasRestoredSearchRef = useRef(false);

  const viewMode = useUIStore((s) => s.seriesView);
  const setViewMode = useUIStore((s) => s.setSeriesView);
  const posterSize = useUIStore((s) => s.seriesPosterSize);
  const setPosterSize = useUIStore((s) => s.setSeriesPosterSize);
  const sort = useUIStore((s) => s.seriesSort);
  const setSort = useUIStore((s) => s.setSeriesSort);
  const sortDir = useUIStore((s) => s.seriesSortDirection);
  const setSortDir = useUIStore((s) => s.setSeriesSortDirection);
  const filter = useUIStore((s) => s.seriesFilter);
  const setFilter = useUIStore((s) => s.setSeriesFilter);
  const instanceFilter = useUIStore((s) => s.seriesInstanceFilter);
  const setInstanceFilter = useUIStore((s) => s.setSeriesInstanceFilter);
  const watchFilter = useUIStore((s) => s.seriesWatchFilter);
  const setWatchFilter = useUIStore((s) => s.setSeriesWatchFilter);
  const facetFilter = useUIStore((s) => s.seriesFacetFilter);
  const setFacetFilter = useUIStore((s) => s.setSeriesFacetFilter);
  const savedFilters = useUIStore((s) => s.seriesSavedFilters);
  const setSavedFilters = useUIStore((s) => s.setSeriesSavedFilters);
  // A series carries no cutoff state, so Cutoff Unmet reads Sonarr's Wanted list, only while it is picked.
  const cutoffFilterOn = filter.includes('cutoffUnmet');
  const cutoffQuery = useQuery({
    queryKey: queryKeys.cutoffUnmetSeries(),
    queryFn: jsonFetcher<{ series: string[]; incomplete: string[] }>('/api/sonarr/cutoff-unmet'),
    enabled: cutoffFilterOn,
    staleTime: 60_000,
  });
  const cutoffUnmetKeys = useMemo(
    () => (cutoffQuery.data ? new Set(cutoffQuery.data.series) : undefined),
    [cutoffQuery.data]
  );
  const cutoffIncomplete = cutoffFilterOn ? cutoffQuery.data?.incomplete.join(', ') : undefined;
  useEffect(() => {
    if (cutoffIncomplete) toast.warning(`Cutoff Unmet may be missing series from ${cutoffIncomplete}.`);
  }, [cutoffIncomplete]);
  const cutoffFailed = cutoffFilterOn && cutoffQuery.isError;
  useEffect(() => {
    if (cutoffFailed) toast.error("Couldn't load Cutoff Unmet from Sonarr.");
  }, [cutoffFailed]);
  // Only Cutoff Unmet picked: every row waits on Sonarr's list. With other statuses
  // (which match any one) their rows show while it loads.
  const waitingForCutoff = cutoffFilterOn && filter.length === 1 && cutoffQuery.isPending;
  const visibleFieldsByMode = useUIStore((s) => s.seriesVisibleFields);
  const setVisibleFieldsForMode = useUIStore((s) => s.setSeriesVisibleFields);
  const search = useUIStore((s) => s.seriesSearch);
  const setSearch = useUIStore((s) => s.setSeriesSearch);
  const deferredSearch = useDeferredValue(search);

  const visibleFields = visibleFieldsByMode[viewMode];
  const setVisibleFields = useCallback(
    (fields: string[]) => setVisibleFieldsForMode(viewMode, fields),
    [viewMode, setVisibleFieldsForMode]
  );

  const persistViewState = useCallback((searchValue = search) => {
    setListViewState('series', { scrollY: 0, search: searchValue });
  }, [search]);

  useEffect(() => {
    if (hasRestoredSearchRef.current) return;
    hasRestoredSearchRef.current = true;

    const saved = getListViewState('series');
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
  }, [viewMode, posterSize, loading, series.length, search, filter, facetFilter, watchFilter, instanceFilter]);

  useEffect(() => {
    persistViewState(search);
  }, [search, persistViewState]);

  const handleSearch = useCallback((v: string) => setSearch(v), [setSearch]);
  const handleNavigateToDetail = useCallback(() => {
    persistViewState(search);
  }, [persistViewState, search]);

  // Connected instances derived from the (already instance-tagged) list. The
  // badge/filter only appear when more than one instance of the type exists.
  const instances = useMemo(() => {
    const m = new Map<string, string>();
    for (const s of series) if (s.instanceId) m.set(s.instanceId, instanceName(s.instanceLabel, 'sonarr') ?? s.instanceId);
    return [...m].map(([id, label]) => ({ id, label }));
  }, [series]);
  const multiInstance = instances.length > 1;
  const hrefForSeries = useCallback(
    (s: SonarrSeriesListItem) => (s.instanceId ? `/series/${s.id}?instance=${s.instanceId}` : `/series/${s.id}`),
    []
  );

  // Selection keys are composite so ids that repeat across instances stay distinct.
  const keyOf = useCallback((s: SonarrSeriesListItem) => `${s.instanceId ?? ''}:${s.id}`, []);
  const preparedRows = useMemo(() => prepareSeriesRows(series), [series]);
  const seriesByKey = useMemo(() => {
    const map = new Map<string, SonarrSeriesListItem>();
    for (const row of preparedRows) map.set(row.key, row.item);
    return map;
  }, [preparedRows]);

  // Drop a stale instance filter if that instance is no longer connected.
  useEffect(() => {
    if (instanceFilter !== 'all' && !instances.some((i) => i.id === instanceFilter)) {
      setInstanceFilter('all');
    }
  }, [instances, instanceFilter, setInstanceFilter]);

  const baseRows = useMemo(() => deriveSeriesBaseRows(preparedRows, {
    filter: filter as SeriesFilter[],
    facets: facetFilter,
    cutoffUnmetKeys,
    instanceFilter,
    sort: sort as SeriesSortKey,
    sortDir,
    watchPredicate: canFilterByWatchStatus && watchMapReady && watchFilter !== 'all'
      ? (item) => matchesWatchFilter(watchFilter, watchLookup, 'sonarr', item.instanceId, item.id)
      : undefined,
  }), [preparedRows, filter, facetFilter, cutoffUnmetKeys, instanceFilter, sort, sortDir, canFilterByWatchStatus, watchMapReady, watchFilter, watchLookup]);

  const filtered = useMemo(
    () => preparedItems(searchPreparedRows(baseRows, deferredSearch)),
    [baseRows, deferredSearch],
  );
  useAnnounceResults(deferredSearch.trim() && !loading ? filtered.length : null);

  // ── Bulk selection ────────────────────────────────────────────────────────
  const allFilteredSelected = filtered.length > 0 && filtered.every((s) => selectedKeys.has(keyOf(s)));
  const toggleSelectAll = useCallback(() => {
    // Deselect only the filtered keys (not clear()) so any selection made under a
    // different filter is preserved — the mirror of selectMany(filtered) above.
    if (allFilteredSelected) deselectMany(filtered.map(keyOf));
    else selectMany(filtered.map(keyOf));
  }, [allFilteredSelected, deselectMany, selectMany, filtered, keyOf]);

  const selectedSeries = useMemo(() => {
    const selected: SonarrSeriesListItem[] = [];
    for (const key of selectedKeys) {
      const item = seriesByKey.get(key);
      if (item) selected.push(item);
    }
    return selected;
  }, [selectedKeys, seriesByKey]);

  const fanOutItems = useCallback(async (
    items: SonarrSeriesListItem[],
    run: (instanceId: string | undefined, ids: number[]) => Promise<Response>,
    opts?: Parameters<typeof bulkFanOut>[2],
  ) => {
    const groups = new Map<string | undefined, number[]>();
    for (const item of items) {
      const list = groups.get(item.instanceId) ?? [];
      list.push(item.id);
      groups.set(item.instanceId, list);
    }
    return bulkFanOut(groups, run, opts);
  }, []);

  const runMonitor = useCallback(async (items: SonarrSeriesListItem[], monitored: boolean, leaveSelection = false) => {
    const { ok, fail, firstError } = await fanOutItems(items, (instanceId, ids) =>
      fetch(`/api/sonarr/editor${instanceId ? `?instanceId=${encodeURIComponent(instanceId)}` : ''}`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids, monitored }),
      }));
    reportBulkMonitoring(monitored, ok, fail, { noun: 'series', pluralNoun: 'series', reason: firstError });
    await refetchSeries();
    if (fail === 0 && leaveSelection) exit();
    return fail === 0;
  }, [fanOutItems, refetchSeries, exit]);

  const handleMonitor = useCallback(
    (monitored: boolean) => runMonitor(selectedSeries, monitored, true).then(() => undefined),
    [runMonitor, selectedSeries],
  );

  const handleApplyTags = useCallback(async (labels: string[], mode: 'add' | 'remove' | 'replace') => {
    const { ok, fail, firstError } = await fanOutItems(selectedSeries, (instanceId, ids) =>
      fetch(`/api/sonarr/editor${instanceId ? `?instanceId=${encodeURIComponent(instanceId)}` : ''}`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids, tags: labels, applyTags: mode }),
      }));
    reportBulk(
      mode === 'add' ? 'Tagged' : mode === 'remove' ? 'Untagged' : 'Replaced tags on',
      ok,
      fail,
      { noun: 'series', pluralNoun: 'series', reason: firstError }
    );
    await refetchSeries();
    if (fail === 0) exit();
  }, [fanOutItems, selectedSeries, refetchSeries, exit]);

  const runSearch = useCallback(async (items: SonarrSeriesListItem[], leaveSelection = false) => {
    const { ok, fail, firstError } = await fanOutItems(items,
      (instanceId, ids) =>
        fetch(`/api/sonarr/command${instanceId ? `?instanceId=${encodeURIComponent(instanceId)}` : ''}`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'SeriesSearch', seriesIds: ids }),
        }),
      { countResult: parseSeriesSearchTallies },
    );
    reportBulk('Searching', ok, fail, { noun: 'series', pluralNoun: 'series', reason: firstError });
    if (fail === 0 && leaveSelection) exit();
    return fail === 0;
  }, [fanOutItems, exit]);

  const handleBulkSearch = useCallback(
    () => runSearch(selectedSeries, true).then(() => undefined),
    [runSearch, selectedSeries],
  );

  const runDelete = useCallback(async (
    items: SonarrSeriesListItem[],
    deleteFiles: boolean,
    addImportListExclusion: boolean,
    leaveSelection = false,
  ) => {
    const { ok, fail, firstError } = await fanOutItems(items, (instanceId, ids) =>
      fetch(`/api/sonarr/editor${instanceId ? `?instanceId=${encodeURIComponent(instanceId)}` : ''}`, {
        method: 'DELETE', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids, deleteFiles, addImportListExclusion }),
      }));
    reportBulk('Deleted', ok, fail, { noun: 'series', pluralNoun: 'series', reason: firstError });
    // Discover and Anime drop the deleted copies at once. Which ones failed isn't
    // known after a partial failure, so then they only refetch.
    if (ok > 0) {
      invalidateAfterLibraryRemove(queryClient, 'sonarr', fail === 0 ? items.map((item) => ({ id: item.id, instanceId: item.instanceId })) : []);
    }
    await refetchSeries();
    if (fail === 0 && leaveSelection) exit();
    return fail === 0;
  }, [fanOutItems, queryClient, refetchSeries, exit]);

  const handleDelete = useCallback(
    (deleteFiles: boolean, addImportListExclusion: boolean) =>
      runDelete(selectedSeries, deleteFiles, addImportListExclusion, true).then(() => undefined),
    [runDelete, selectedSeries],
  );

  // "More" sheet. Profile ids and root folders are per-instance, so the sheet offers
  // those pickers only when every selected item is on one instance (null = mixed).
  const selectedInstance = useMemo(() => {
    const ids = new Set(selectedSeries.map((item) => item.instanceId));
    return ids.size === 1 ? [...ids][0] : null;
  }, [selectedSeries]);

  const handleBulkEdit = useCallback(async (changes: BulkEditChanges) => {
    const { ok, fail, firstError, failedInstanceIds } = await fanOutItems(selectedSeries, (instanceId, ids) =>
      sendSeriesBulkEdit(instanceId, ids, changes));
    reportBulk('Updated', ok, fail, { noun: 'series', pluralNoun: 'series', reason: firstError });
    await refetchSeries();
    if (fail === 0) exit();
    // Partial failure: the sheet stays open with only the failed instances' items selected.
    else deselectMany(itemsOnSucceededInstances(selectedSeries, failedInstanceIds).map(keyOf));
    return fail === 0;
  }, [fanOutItems, selectedSeries, refetchSeries, exit, deselectMany, keyOf]);

  const handleOrganize = useCallback(async () => {
    const { ok, fail, firstError, failedInstanceIds } = await fanOutItems(selectedSeries, (instanceId, ids) =>
      fetch(`/api/sonarr/command${instanceId ? `?instanceId=${encodeURIComponent(instanceId)}` : ''}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'RenameSeries', seriesIds: ids }),
      }));
    reportBulk('Organizing', ok, fail, { noun: 'series', pluralNoun: 'series', reason: firstError });
    if (fail === 0) exit();
    // Partial failure: the sheet stays open with only the failed instances' items selected.
    else deselectMany(itemsOnSucceededInstances(selectedSeries, failedInstanceIds).map(keyOf));
    return fail === 0;
  }, [fanOutItems, selectedSeries, exit, deselectMany, keyOf]);

  const confirmSingleDelete = useCallback(async (deleteFiles: boolean, addImportListExclusion: boolean) => {
    if (!deleteTarget || deletingTarget) return;
    setDeletingTarget(true);
    try {
      if (await runDelete([deleteTarget], deleteFiles, addImportListExclusion)) setDeleteTarget(null);
    } finally {
      setDeletingTarget(false);
    }
  }, [deleteTarget, deletingTarget, runDelete]);

  const buildContextActions = useCallback((item: SonarrSeriesListItem): ContextActionGroup[] => {
      const key = keyOf(item);
      const seriesWatch = watchLookup({
        scope: 'sonarr',
        instanceId: item.instanceId,
        arrId: item.id,
        kind: 'series',
      });
      const watchedAction = buildMarkWatchedContextAction({
        status: seriesWatch,
        canWrite: canSetWatched,
        isWriting: isWritingWatched,
        setWatched,
      });
      return [
        {
          id: 'navigation',
          actions: [
            { id: 'open', label: 'Open details', href: hrefForSeries(item), onNavigate: handleNavigateToDetail },
            ...(canEditSeries
              ? [{
                  id: 'edit',
                  label: 'Edit',
                  icon: <Pencil className="h-4 w-4" />,
                  href: arrEditHref('series', item.id, item.instanceId),
                }]
              : []),
          ],
        },
        {
          id: 'state',
          actions: [
            ...(watchedAction ? [watchedAction] : []),
            ...(canMonitor
              ? [{
                  id: 'monitor',
                  label: item.monitored ? 'Unmonitor' : 'Monitor',
                  icon: item.monitored ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />,
                  onSelect: () => { void runMonitor([item], !item.monitored); },
                }]
              : []),
          ],
        },
        {
          id: 'organize',
          actions: [
            ...(canSearch
              ? [{
                  id: 'search',
                  label: 'Automatic search',
                  icon: <Search className="h-4 w-4" />,
                  onSelect: () => { void runSearch([item]); },
                }]
              : []),
            ...(canManageFiles
              ? [{
                  id: 'files',
                  label: 'Manage episodes',
                  icon: <FileStack className="h-4 w-4" />,
                  href: arrManageHref('series', item.id, item.title, item.instanceId),
                }]
              : []),
            ...(canSearch && canManageFiles
              ? [{
                  id: 'rename',
                  label: 'Preview rename…',
                  icon: <FileEdit className="h-4 w-4" />,
                  onSelect: () => {
                    setRenameTarget({
                      title: item.title,
                      seriesId: item.id,
                      instanceId: item.instanceId,
                    });
                  },
                }]
              : []),
          ],
        },
        {
          id: 'actions',
          actions: [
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
                  label: 'Delete series',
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
    hrefForSeries,
    handleNavigateToDetail,
    watchLookup,
    canSetWatched,
    isWritingWatched,
    setWatched,
    canEditSeries,
    canMonitor,
    canSearch,
    canManageFiles,
    canBulk,
    canDelete,
    runMonitor,
    runSearch,
    enter,
    toggle,
  ]);

  const contextActionsForSeries = useCallback(
    (item: SonarrSeriesListItem) => buildContextActions(item),
    [buildContextActions],
  );

  const contextActionsForTableRow = useCallback((row: { id: number; instanceId?: string }) => {
    const item = seriesByKey.get(`${row.instanceId ?? ''}:${row.id}`);
    return item ? buildContextActions(item) : [];
  }, [buildContextActions, seriesByKey]);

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

  const tableRows = useMemo(() => (effectiveView === 'table' ? filtered.map((s) => ({
    id: s.id,
    title: s.title,
    year: s.year,
    href: hrefForSeries(s),
    instanceId: s.instanceId,
    instanceLabel: multiInstance ? instanceName(s.instanceLabel, 'sonarr') : undefined,
    monitored: s.monitored,
    status: s.status,
    images: s.images,
    qualityProfile: s.qualityProfileName,
    network: s.network,
    rating: s.ratings?.value,
    sizeOnDisk: s.statistics.sizeOnDisk,
    episodeProgress: `${s.statistics.episodeCount}/${s.statistics.totalEpisodeCount}`,
    runtime: s.runtime,
    genres: s.genres,
  })) : []), [effectiveView, filtered, multiInstance, hrefForSeries]);

  // Table headers sort through the same store state as the toolbar dropdown:
  // picking the active key toggles direction; a new key gets its natural default.
  const handleHeaderSort = useCallback((key: string) => {
    if (sort === key) {
      setSortDir(sortDir === 'asc' ? 'desc' : 'asc');
    } else {
      setSort(key as typeof sort);
      const alphabetic = ['title', 'network', 'qualityProfile', 'path', 'originalLanguage', 'tags'];
      setSortDir(alphabetic.includes(key) ? 'asc' : 'desc');
    }
  }, [sort, sortDir, setSort, setSortDir]);

  const filterMenu = useLibraryFilterMenu({
    items: series,
    status: filter,
    setStatus: setFilter,
    facets: facetFilter,
    setFacets: setFacetFilter,
    instance: instanceFilter,
    setInstance: setInstanceFilter,
    watch: watchFilter,
    setWatch: setWatchFilter,
    saved: savedFilters,
    updateSaved: (update) => setSavedFilters(update(useUIStore.getState().seriesSavedFilters)),
  });
  // The filter menu's choices, named so a filtered library is never mistaken
  // for the whole one. The search box is a filter too, but shows itself.
  const menuFilters: ActiveFilter[] = [
    ...multiSelectFilters(filter, filterOptions, setFilter),
    ...filterMenu.facetChips,
    // Same gate as the filter itself: until the watch map loads it hides nothing.
    ...(canFilterByWatchStatus && watchMapReady && watchFilter !== 'all'
      ? [{
        id: 'watch',
        label: watchFilter === 'watched' ? 'Watched' : 'Not watched',
        onRemove: () => setWatchFilter('all'),
      }]
      : []),
    ...(instanceFilter !== 'all'
      ? [{
        id: 'instance',
        label: withAppName(instances.find((i) => i.id === instanceFilter)?.label ?? 'Instance', 'sonarr'),
        onRemove: () => setInstanceFilter('all'),
      }]
      : []),
  ];
  const activeFilters = [...menuFilters, ...searchFilter(search, () => setSearch(''))];
  const clearFilters = () => {
    filterMenu.clearMenuFilters();
    setSearch('');
  };
  const activeSortLabel = sortOptions.find((o) => o.value === sort)?.label ?? 'Title';

  return (
    <div className="space-y-3 animate-content-in" style={toolbarStyle}>
      <PullToRefresh onRefresh={() => refetchSeries()} disabled={selectionMode} />
      <PageTitle>Series</PageTitle>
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
            {canFilterByWatchStatus && (
              <>
                <ResponsiveMenuSeparator />
                <ResponsiveMenuLabel>Watch status</ResponsiveMenuLabel>
                <ResponsiveMenuCheckboxItem
                  checked={watchFilter === 'all'}
                  onCheckedChange={() => setWatchFilter('all')}
                >
                  All
                </ResponsiveMenuCheckboxItem>
                <ResponsiveMenuCheckboxItem
                  checked={watchFilter === 'watched'}
                  onCheckedChange={() => setWatchFilter('watched')}
                >
                  Watched
                </ResponsiveMenuCheckboxItem>
                <ResponsiveMenuCheckboxItem
                  checked={watchFilter === 'unwatched'}
                  onCheckedChange={() => setWatchFilter('unwatched')}
                >
                  Not watched
                </ResponsiveMenuCheckboxItem>
              </>
            )}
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
                  className={`${isAdmin ? 'max-[367px]:hidden ' : ''}p-2 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg transition-colors ${
                    selectionMode ? 'bg-primary text-primary-foreground' : 'hover:bg-accent active:bg-accent/80'
                  }`}
                  aria-label={selectionMode ? 'Exit selection' : 'Select series'}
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
                className={`${isAdmin ? 'max-md:hidden' : 'max-[367px]:hidden'} p-2 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg hover:bg-accent active:bg-accent/80 transition-colors disabled:opacity-60 disabled:cursor-default`}
                aria-label="Refresh Series"
              >
                <RefreshCw className={`h-5 w-5 ${refreshing ? 'animate-spin' : ''}`} />
              </button>
            </TooltipTrigger>
            <TooltipContent>Refresh Series</TooltipContent>
          </Tooltip>

          {isAdmin && (
            <LibraryCommandsMenu service="sonarr" busy={refreshing}>
              {below367 && !selectionMode && (
                <ResponsiveMenuActionItem onSelect={enter}>
                  <ListChecks className="h-4 w-4" />
                  Select series
                </ResponsiveMenuActionItem>
              )}
              {belowMd && (
                <ResponsiveMenuActionItem onSelect={() => { void refresh(); }} disabled={refreshing}>
                  <RefreshCw className="h-4 w-4" />
                  Refresh list
                </ResponsiveMenuActionItem>
              )}
            </LibraryCommandsMenu>
          )}

          {canAddSeries && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Link
                  href="/series/add"
                  className="relative touch-target touch-target-center ml-1 max-[367px]:ml-0 md:ml-0 md:p-2 md:min-h-[44px] md:min-w-[44px] p-1 min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 active:bg-primary/80 transition-colors"
                  aria-label="Add Series"
                >
                  <Plus className="md:h-5 md:w-5 h-6 w-6" />
                </Link>
              </TooltipTrigger>
              <TooltipContent>Add Series</TooltipContent>
            </Tooltip>
          )}
        </div>

        <SearchBar value={search} onChange={handleSearch} placeholder="Search series…" historyKey="series" debounceMs={250} />
      </div>
      {/* Below the sticky toolbar, so it can't push over sticky table headers;
          the filter button's dot stays in view. */}
      <ActiveFilterBar filters={activeFilters} onClearAll={clearFilters} />
      {!search && !selectionMode && <LeavingSoonShelf type="series" />}

      {(() => {
        if ((loading && series.length === 0) || waitingForCutoff) {
          return <MediaGridSkeleton gridClassName={posterGridClass} />;
        }

        if (filtered.length === 0) {
          // Distinguish a fetch failure (nothing cached) from a genuinely empty
          // library — the former offers Retry, not "add a connection". Offline,
          // a first load pauses instead of failing, so it has no error.
          if ((isError || offline) && series.length === 0) {
            return (
              <div className="text-center py-12 text-muted-foreground">
                <p>{offline ? "You're offline" : "Couldn't load your library — check the connection."}</p>
                <button
                  onClick={() => void refetchSeries()}
                  className="mt-3 inline-flex items-center justify-center rounded-lg border border-border px-3 py-1.5 text-sm hover:bg-accent active:bg-accent/80 transition-colors"
                >
                  Retry
                </button>
              </div>
            );
          }
          return (
            <div className="text-center py-12 text-muted-foreground">
              {series.length === 0
                ? 'No series yet. They come from Sonarr, connected in Settings.'
                : cutoffFailed
                  ? "Couldn't load Cutoff Unmet from Sonarr."
                  : 'No series match your filters.'}
            </div>
          );
        }

        if (effectiveView === 'posters') {
          const virtualRows = posterVirtualizer.getVirtualItems();
          const firstRow = virtualRows[0];
          const lastRow = virtualRows[virtualRows.length - 1];
          const startIndex = (firstRow?.index ?? 0) * posterColumns;
          const endIndex = Math.min(filtered.length, ((lastRow?.index ?? 0) + 1) * posterColumns);
          const visibleSeries = filtered.slice(startIndex, endIndex);
          const topSpacerHeight = firstRow ? Math.max(0, firstRow.start - contentOffsetTop) : 0;
          const bottomSpacerHeight = lastRow
            ? Math.max(0, posterVirtualizer.getTotalSize() - (lastRow.end - contentOffsetTop))
            : 0;

          return (
            <div ref={contentRef}>
              {topSpacerHeight > 0 && <div style={{ height: topSpacerHeight }} />}
              <div className={posterGridClass}>
                {visibleSeries.map((s, i) => (
                  <MediaCard
                    key={`${s.instanceId ?? ''}:${s.id}`}
                    title={s.title}
                    year={s.year}
                    images={s.images}
                    status={s.status}
                    monitored={s.monitored}
                    type="series"
                    href={hrefForSeries(s)}
                    visibleFields={visibleFields}
                    watchLookup={{ scope: 'sonarr', instanceId: s.instanceId, arrId: s.id }}
                    rating={s.ratings?.value}
                    instanceLabel={multiInstance ? instanceName(s.instanceLabel, 'sonarr') : undefined}
                    onNavigate={handleNavigateToDetail}
                    imagePriority={startIndex + i < Math.min(posterColumns * 2, 4)}
                    selectable={selectionMode}
                    selected={selectedKeys.has(keyOf(s))}
                    onToggleSelect={() => toggle(keyOf(s))}
                    contextActionGroups={contextActionsForSeries(s)}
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
          const visibleSeries = filtered.slice(startIndex, endIndex);
          const topSpacerHeight = firstRow ? Math.max(0, firstRow.start - contentOffsetTop) : 0;
          const bottomSpacerHeight = lastRow
            ? Math.max(0, overviewVirtualizer.getTotalSize() - (lastRow.end - contentOffsetTop))
            : 0;

          return (
            <div ref={contentRef} className="space-y-2">
              {topSpacerHeight > 0 && <div style={{ height: topSpacerHeight }} />}
              {visibleSeries.map((s, i) => (
                <MediaOverviewItem
                  key={`${s.instanceId ?? ''}:${s.id}`}
                  title={s.title}
                  year={s.year}
                  images={s.images}
                  href={hrefForSeries(s)}
                  type="series"
                  monitored={s.monitored}
                  status={s.status}
                  visibleFields={visibleFields}
                  posterSize={posterSize}
                  watchLookup={{ scope: 'sonarr', instanceId: s.instanceId, arrId: s.id }}
                  qualityProfile={s.qualityProfileName}
                  network={s.network}
                  overview={s.overview}
                  rating={s.ratings?.value}
                  sizeOnDisk={s.statistics.sizeOnDisk}
                  runtime={s.runtime}
                  episodeProgress={`${s.statistics.episodeCount}/${s.statistics.totalEpisodeCount}`}
                  genres={s.genres}
                  instanceLabel={multiInstance ? instanceName(s.instanceLabel, 'sonarr') : undefined}
                  onNavigate={handleNavigateToDetail}
                  imagePriority={startIndex + i < 6}
                  selectable={selectionMode}
                  selected={selectedKeys.has(keyOf(s))}
                  onToggleSelect={() => toggle(keyOf(s))}
                  contextActionGroups={contextActionsForSeries(s)}
                />
              ))}
              {bottomSpacerHeight > 0 && <div style={{ height: bottomSpacerHeight }} />}
            </div>
          );
        }

        return (
          <div ref={contentRef}>
            <MediaTable
              type="series"
              watchScope="sonarr"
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
                title: 'title',
                year: 'year',
                qualityProfile: 'qualityProfile',
                network: 'network',
                sizeOnDisk: 'sizeOnDisk',
                monitored: 'monitored',
                rating: 'rating',
                episodeProgress: 'episodes',
              }}
              resetPageKey={`${search}|${filter.join(',')}|${JSON.stringify(facetFilter)}|${instanceFilter}|${watchFilter}|${sort}|${sortDir}`}
            />
          </div>
        );
      })()}

      {filterMenu.dialogs}

      <RenamePreviewDialog
        open={renameTarget !== null}
        onOpenChange={(open) => { if (!open) setRenameTarget(null); }}
        service="sonarr"
        mediaId={renameTarget?.seriesId ?? 0}
        mediaTitle={renameTarget?.title ?? ''}
        instanceId={renameTarget?.instanceId}
      />

      <MediaDeleteConfirmDialog
        key={deleteTarget ? keyOf(deleteTarget) : 'no-delete-target'}
        open={deleteTarget !== null}
        onOpenChange={(open) => { if (!open && !deletingTarget) setDeleteTarget(null); }}
        title={`Delete “${deleteTarget?.title ?? ''}”?`}
        description={`This removes the series from its connected service.`}
        showImportListExclusion
        busy={deletingTarget}
        onConfirm={confirmSingleDelete}
      />

      {selectionMode && (
        <BulkActionBar
          count={selectedCount}
          hiddenCount={selectedSeries.length - filtered.filter((item) => selectedKeys.has(keyOf(item))).length}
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
          itemNoun="series"
          bulkEdit={{
            service: 'sonarr',
            instanceId: selectedInstance,
            isAdmin,
            canChangePath,
            canEditMonitoring: canMonitor,
            canOrganize: canSearch && canManageFiles,
            onApply: handleBulkEdit,
            onOrganize: handleOrganize,
          }}
        />
      )}
    </div>
  );
}
