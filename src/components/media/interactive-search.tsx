'use client';

import { useState, useMemo, useEffect, useRef } from 'react';
import { notFound } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, jsonFetcher } from '@/lib/query-fetch';
import { searchReleases } from '@/lib/release-search';
import { usePinInstance } from '@/lib/hooks/use-pin-instance';
import { PageHeader } from '@/components/layout/page-header';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { SearchInput } from '@/components/media/search-input';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuCheckboxItem,
  DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem,
  DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Download, Loader2, AlertTriangle, ArrowUpDown, Users, HardDrive,
  Clock, ShieldAlert, Filter, Copy, ExternalLink,
  SlidersHorizontal, Check, RefreshCw,
} from 'lucide-react';
import { toast } from 'sonner';
import { GrabAnywayDialog, ManualGrabSheet, type GrabOutcome, type SearchedItem } from '@/components/media/manual-grab';
import type { Release, DownloadClient } from '@/types';
import { useAnnounceResults } from '@/lib/announce';

interface InteractiveSearchProps {
  /** What is being searched for, shown under the page title. */
  subtitle: string;
  service: 'sonarr' | 'radarr' | 'lidarr';
  /** Ids from the route; every value but instanceId must be a whole number. */
  searchParams: Record<string, string | number>;
  /**
   * Sonarr/Radarr: the series, season and episode (or movie) from the route,
   * for a release the *arr couldn't match (Grab anyway / Manual grab). Whole numbers.
   */
  searchedItem?: Record<string, string | number>;
  showSeasonPackFilter?: boolean;
}

/** A row's grab, as Sonarr's own list shows it: in flight, done, or failed (with why). */
type RowGrab = { status: 'grabbing' | 'grabbed' | 'failed'; error?: string };

// A search asks every indexer and can take half a minute, so going back to the
// item and returning shows the same results instead of searching again.
const RESULTS_FRESH_MS = 5 * 60_000;

function formatBytes(bytes: number) {
  if (!bytes) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
}

function protocolBadge(protocol: string) {
  if (protocol === 'usenet') return <Badge variant="secondary" className="text-[10px]">Usenet</Badge>;
  return <Badge variant="outline" className="text-[10px]">Torrent</Badge>;
}

// CF score badge — neutral at 0, green when positive, red when negative.
// Matched custom-format names (if any) surface as a tooltip to keep the row light.
function cfScoreBadge(score: number, formatNames?: string[]) {
  const tone = score > 0
    ? 'text-emerald-500 border-emerald-500/40'
    : score < 0
      ? 'text-rose-500 border-rose-500/40'
      : 'text-muted-foreground';
  return (
    <Badge
      variant="outline"
      className={`text-[10px] tabular-nums ${tone}`}
      title={formatNames && formatNames.length > 0 ? formatNames.join(', ') : undefined}
    >
      CF {score > 0 ? `+${score}` : score}
    </Badge>
  );
}

// Up to two language chips, then a "+k" overflow marker to protect the mobile row.
function languageChips(languages?: { id: number; name: string }[]) {
  const named = (languages ?? []).filter((l) => l.name);
  if (named.length === 0) return null;
  const shown = named.slice(0, 2);
  const extra = named.length - shown.length;
  return (
    <>
      {shown.map((lang, i) => (
        <Badge key={`${lang.id}-${i}`} variant="secondary" className="text-[10px]">{lang.name}</Badge>
      ))}
      {extra > 0 && (
        <span className="text-[10px] text-muted-foreground" title={named.map((l) => l.name).join(', ')}>+{extra}</span>
      )}
    </>
  );
}

const NO_ITEM: Record<string, string | number> = {};

type SortKey = 'quality' | 'size' | 'seeders' | 'age' | 'customFormatScore';

const SORT_LABELS: Record<SortKey, string> = {
  quality: 'Quality',
  size: 'Size',
  seeders: 'Seeders',
  age: 'Age',
  customFormatScore: 'CF Score',
};

/**
 * The interactive search page: searches the indexers for one movie, season,
 * episode or album as soon as it opens, then lets the user filter, sort and
 * grab a release (optionally with another download client).
 *
 * A page rather than a drawer, so a stray swipe or tap outside can't throw
 * away a search in progress or the results being read; Back leaves it.
 */
export function InteractiveSearch({
  subtitle,
  service,
  searchParams,
  searchedItem = NO_ITEM,
  showSeasonPackFilter = false,
}: InteractiveSearchProps) {
  if (
    !Object.entries(searchParams).every(([key, value]) => key === 'instanceId' || /^\d+$/.test(String(value)))
    || !Object.values(searchedItem).every((value) => /^\d+$/.test(String(value)))
  ) {
    notFound();
  }
  // Lidarr keeps its plain grab and download-client override (no Manual grab there yet).
  const hasManualGrab = service !== 'lidarr';
  const [sortKey, setSortKey] = useState<SortKey>('quality');
  const [sortAsc, setSortAsc] = useState(false);

  // Filters
  const [textFilter, setTextFilter] = useState('');
  const [indexerFilter, setIndexerFilter] = useState<string[]>([]);
  const [qualityFilter, setQualityFilter] = useState<string[]>([]);
  const [languageFilter, setLanguageFilter] = useState<string[]>([]);
  const [seasonPackFilter, setSeasonPackFilter] = useState<'any' | 'seasonPack' | 'singleEpisode'>('any');

  // Override state (Lidarr's download-client dialog)
  const [overrideRelease, setOverrideRelease] = useState<Release | null>(null);
  const [selectedClientId, setSelectedClientId] = useState<number | null>(null);
  // Sonarr/Radarr: the release awaiting "Grab anyway", and the Manual grab sheet.
  const [confirmRelease, setConfirmRelease] = useState<Release | null>(null);
  const [manual, setManual] = useState<{ release: Release; key: number } | null>(null);
  const [manualOpen, setManualOpen] = useState(false);
  // The sheet's series and episode lists open full screen in place of the page;
  // back on it, the list is where the user left it (null: nothing to restore).
  const [fullScreen, setFullScreen] = useState(false);
  const pageScroll = useRef<number | null>(null);

  const { instanceId: searchedInstance, ...itemParams } = searchParams;
  const instanceId = searchedInstance !== undefined ? String(searchedInstance) : undefined;
  const searchQueryString = new URLSearchParams(
    Object.entries(searchParams).map(([k, v]) => [k, String(v)]),
  ).toString();
  // The instance apart from the item, so usePinInstance can move what is loaded.
  const searchKey = [new URLSearchParams(Object.entries(itemParams).map(([k, v]) => [k, String(v)])).toString(), instanceId ?? 'default'];
  const releaseUrl = `/api/${service}/release?${searchQueryString}`;

  // searchReleases throws on !ok so a 401 (revoked session) redirects via the
  // global handler; other failures show on the page with Try again. A search
  // runs only when asked: no automatic retry, and no re-run on reconnect
  // behind the user reading the results.
  const releasesQuery = useQuery({
    queryKey: ['release-search', service, ...searchKey],
    queryFn: ({ signal }) => searchReleases(releaseUrl, signal),
    staleTime: RESULTS_FRESH_MS,
    retry: false,
    meta: { refetchOnReconnect: false },
  });
  // After a grab, the next visit searches afresh (the list on screen stays):
  // cached results would no longer show the release as already queued.
  const queryClient = useQueryClient();
  const expireSearches = () => queryClient.invalidateQueries({ queryKey: ['release-search', service], refetchType: 'none' });
  const releases = useMemo(() => releasesQuery.data?.releases ?? [], [releasesQuery.data]);
  const loading = releasesQuery.isFetching;

  // Per-row grab state, for the results it was made on: a new search starts clean.
  // Read through a ref, so a grab that ends after a new search doesn't reset it.
  const [grabs, setGrabs] = useState<{ at: number; rows: Record<string, RowGrab> }>({ at: 0, rows: {} });
  const resultsAt = useRef(releasesQuery.dataUpdatedAt);
  useEffect(() => { resultsAt.current = releasesQuery.dataUpdatedAt; }, [releasesQuery.dataUpdatedAt]);
  const rowGrabs = grabs.at === releasesQuery.dataUpdatedAt ? grabs.rows : {};
  const setRowGrab = (guid: string, grab: RowGrab) => setGrabs((prev) => ({
    at: resultsAt.current,
    rows: { ...(prev.at === resultsAt.current ? prev.rows : {}), [guid]: grab },
  }));

  // The page's own item, in numbers: what Manual grab starts from.
  const searched: SearchedItem = Object.fromEntries(Object.entries(searchedItem).map(([k, v]) => [k, Number(v)]));
  // What "Grab anyway" sends, as Sonarr's own UI does: the search's episode, season or movie.
  const searchContext = Object.fromEntries(
    Object.entries(searchParams).filter(([k]) => k !== 'instanceId').map(([k, v]) => [k, Number(v)]),
  );
  // An address without an instance stays with the one it searched, also when another becomes the default.
  usePinInstance(instanceId, releasesQuery.data?.instanceId);

  // Download clients load lazily when the override sheet opens (cached after).
  const clientsQuery = useQuery({
    queryKey: [service, 'downloadclients', ...searchKey],
    queryFn: jsonFetcher<DownloadClient[]>(`/api/${service}/downloadclient?${searchQueryString}`),
    enabled: overrideRelease !== null || manualOpen,
    select: (d) => (Array.isArray(d) ? d.filter((c) => c.enable) : []),
  });
  const downloadClients = clientsQuery.data ?? [];
  const loadingClients = clientsQuery.isLoading;

  useEffect(() => {
    if (clientsQuery.isError && !(clientsQuery.error instanceof ApiError && clientsQuery.error.status === 401)) {
      toast.error('Failed to load download clients');
    }
  }, [clientsQuery.isError, clientsQuery.error]);

  // One mutation for every Sonarr/Radarr/Lidarr grab (plain, Grab anyway,
  // Manual grab), so a 401 reaches the global redirect; each row keeps its own state.
  const grabMutation = useMutation({
    mutationFn: async ({ release, body }: { release: Release; body: Record<string, unknown> }) => {
      const res = await fetch(releaseUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ guid: release.guid, indexerId: release.indexerId, ...body }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new ApiError(res.status, data?.error || 'Grab failed', typeof data?.code === 'string' ? data.code : undefined);
      }
    },
    onMutate: ({ release }) => setRowGrab(release.guid, { status: 'grabbing' }),
    onSuccess: (_data, { release }) => {
      setRowGrab(release.guid, { status: 'grabbed' });
      toast.success('Added to download queue');
      void expireSearches();
    },
    onError: (err, { release }) => {
      setRowGrab(release.guid, { status: 'failed', error: err instanceof Error ? err.message : 'Grab failed' });
    },
  });

  /** Grabs and says how it went; the caller shows a failure where it belongs. */
  async function postGrab(release: Release, body: Record<string, unknown>): Promise<GrabOutcome & { status?: number }> {
    try {
      await grabMutation.mutateAsync({ release, body });
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Grab failed',
        code: err instanceof ApiError ? err.code : undefined,
        status: err instanceof ApiError ? err.status : undefined,
      };
    }
  }

  // A grab from the list: a refusal Manual grab can solve opens it, an expired
  // result offers a new search, anything else is a toast (a 401 redirects instead).
  async function grabFromList(release: Release, body: Record<string, unknown>) {
    const outcome = await postGrab(release, body);
    if (outcome.ok || outcome.status === 401) return;
    if (outcome.code === 'unmatched' && hasManualGrab) {
      toast.error(outcome.error);
      openManual(release);
    } else if (outcome.code === 'expired') {
      toast.error(outcome.error, { action: { label: 'Search again', onClick: doSearch } });
    } else {
      toast.error(outcome.error);
    }
  }

  const overrideGrabMutation = useMutation({
    mutationFn: async (vars: { release: Release; clientId: number | null }) => {
      const body: Record<string, unknown> = { guid: vars.release.guid, indexerId: vars.release.indexerId };
      if (vars.clientId !== null) body.downloadClientId = vars.clientId;
      const res = await fetch(releaseUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new ApiError(res.status, data?.error || 'Grab failed');
      }
    },
    // Lidarr's override marks its row as a plain grab does.
    onSuccess: (_data, { release }) => {
      setRowGrab(release.guid, { status: 'grabbed' });
      toast.success('Added to download queue');
      setOverrideRelease(null);
      void expireSearches();
    },
    onError: (err, { release }) => {
      if (err instanceof ApiError && err.status === 401) return;
      setRowGrab(release.guid, { status: 'failed', error: err instanceof Error ? err.message : 'Grab failed' });
      toast.error(err instanceof Error ? err.message : 'Grab failed');
    },
  });
  const overriding = overrideGrabMutation.isPending;

  // Derive available indexers and qualities from results
  const indexers = useMemo(() => {
    const set = new Set<string>();
    releases.forEach((r) => { if (r.indexer) set.add(r.indexer); });
    return [...set].sort();
  }, [releases]);

  const qualities = useMemo(() => {
    const set = new Set<string>();
    releases.forEach((r) => {
      const name = r.quality?.quality?.name;
      if (name) set.add(name);
    });
    return [...set].sort();
  }, [releases]);

  const languageFacets = useMemo(() => {
    const set = new Set<string>();
    releases.forEach((r) => {
      r.languages?.forEach((l) => { if (l.name) set.add(l.name); });
    });
    return [...set].sort();
  }, [releases]);

  // Only surface CF-score UI when at least one release actually has a non-zero
  // score — otherwise every value is 0 and the badge/sort key would be noise.
  const hasCfScores = useMemo(
    () => releases.some((r) => (r.customFormatScore ?? 0) !== 0),
    [releases],
  );

  function doSearch() {
    void releasesQuery.refetch();
  }

  function handleGrab(release: Release) {
    // As in Sonarr/Radarr: a release they couldn't match asks first.
    if (hasManualGrab && release.downloadAllowed === false) {
      setConfirmRelease(release);
      return;
    }
    void grabFromList(release, {});
  }

  function openManual(release: Release) {
    // Taken now: while the sheet is open, a Safari tab's scroll lock reads 0.
    pageScroll.current = window.scrollY;
    setManual((prev) => ({ release, key: (prev?.key ?? 0) + 1 }));
    setManualOpen(true);
  }

  function openOverride(release: Release) {
    if (hasManualGrab) {
      openManual(release);
      return;
    }
    setOverrideRelease(release);
    setSelectedClientId(null);
  }

  // Back on the page where the user left it, once it shows again after a full-screen list.
  useEffect(() => {
    if (!fullScreen && pageScroll.current !== null) window.scrollTo(0, pageScroll.current);
  }, [fullScreen]);

  function handleOverrideGrab() {
    if (!overrideRelease) return;
    overrideGrabMutation.mutate({ release: overrideRelease, clientId: selectedClientId });
  }

  async function copyToClipboard(url: string) {
    try {
      // Throws over plain http too, where there is no clipboard API.
      await navigator.clipboard.writeText(url);
      toast.success('Link copied');
    } catch {
      toast.error('Failed to copy');
    }
  }

  function handleSort(key: SortKey) {
    if (sortKey === key) {
      setSortAsc(!sortAsc);
    } else {
      setSortKey(key);
      setSortAsc(false);
    }
  }

  // A 'customFormatScore' sort can outlive the CF-score UI when a new search
  // has no scores. Fall back to the default so a hidden key can't sort.
  const activeSortKey: SortKey = sortKey === 'customFormatScore' && !hasCfScores ? 'quality' : sortKey;

  // Apply filters then sort
  const filteredAndSorted = useMemo(() => {
    let result = releases;

    if (textFilter) {
      const lower = textFilter.toLowerCase();
      result = result.filter((r) => r.title.toLowerCase().includes(lower));
    }
    if (indexerFilter.length > 0) {
      result = result.filter((r) => !!r.indexer && indexerFilter.includes(r.indexer));
    }
    if (qualityFilter.length > 0) {
      result = result.filter((r) => {
        const name = r.quality?.quality?.name;
        return !!name && qualityFilter.includes(name);
      });
    }
    if (languageFilter.length > 0) {
      result = result.filter((r) => r.languages?.some((l) => languageFilter.includes(l.name)));
    }
    if (seasonPackFilter === 'seasonPack') {
      result = result.filter((r) => r.fullSeason === true);
    } else if (seasonPackFilter === 'singleEpisode') {
      result = result.filter((r) => !r.fullSeason);
    }

    return [...result].sort((a, b) => {
      let cmp = 0;
      switch (activeSortKey) {
        case 'quality':
          cmp = (b.qualityWeight || 0) - (a.qualityWeight || 0);
          break;
        case 'size':
          cmp = b.size - a.size;
          break;
        case 'seeders':
          cmp = (b.seeders || 0) - (a.seeders || 0);
          break;
        case 'age':
          cmp = (a.age || 0) - (b.age || 0);
          break;
        case 'customFormatScore':
          cmp = (b.customFormatScore || 0) - (a.customFormatScore || 0);
          break;
      }
      return sortAsc ? -cmp : cmp;
    });
  }, [releases, textFilter, indexerFilter, qualityFilter, languageFilter, seasonPackFilter, activeSortKey, sortAsc]);
  useAnnounceResults(releasesQuery.isSuccess && !loading ? filteredAndSorted.length : null);

  const hasActiveFilters = !!textFilter || indexerFilter.length > 0 || qualityFilter.length > 0 || languageFilter.length > 0 || seasonPackFilter !== 'any';

  return (
    <>
    {/* Hidden, not unmounted, while Manual grab's series or episode list is open: the results stay as they were. */}
    <div className="animate-content-in" hidden={fullScreen}>
      <PageHeader
        title="Interactive Search"
        subtitle={subtitle}
        rightContent={
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8"
            onClick={doSearch}
            disabled={loading}
            aria-label="Search again"
            title="Search again"
          >
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
          </Button>
        }
      />

      <div className="flex flex-col pb-4">
        {loading ? (
          <div className="space-y-2 py-4" role="status" aria-label="Searching indexers">
            <p className="text-center text-xs text-muted-foreground">Searching indexers…</p>
            {[...Array(6)].map((_, i) => (
              <Skeleton key={i} className="h-16 rounded-lg" />
            ))}
          </div>
        ) : releasesQuery.isError ? (
          <div className="text-center py-12 text-muted-foreground">
            <AlertTriangle className="h-8 w-8 mx-auto mb-2 opacity-50" />
            <p>Search failed</p>
            <Button variant="ghost" className="mt-2" onClick={doSearch}>
              Try again
            </Button>
          </div>
        ) : releases.length === 0 ? (
          <div className="text-center py-12 text-muted-foreground">
            <AlertTriangle className="h-8 w-8 mx-auto mb-2 opacity-50" />
            <p>No releases found</p>
            <Button variant="ghost" className="mt-2" onClick={doSearch}>
              Try again
            </Button>
          </div>
        ) : (
          <>
            {/* Filters stay pinned under the header while the list scrolls. */}
            <div
              className="page-toolbar space-y-2 border-b app-chrome-bar bg-background/95 py-2 mb-2 backdrop-blur-sm"
              // Below the header's whole pinned box: its top padding plus the 2.75rem row.
              style={{ top: 'calc(var(--header-height, 0px) + var(--main-pad-top) + 2.75rem)' }}
            >
              <div className="flex items-center gap-2">
                <div className="relative flex-1">
                  <Filter className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
                  <SearchInput
                    clearable
                    placeholder="Filter releases…"
                    value={textFilter}
                    onChange={setTextFilter}
                    historyKey="interactive-search"
                    className="h-9 pl-8 text-sm"
                  />
                </div>
                {/* Filter dropdowns */}
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button aria-label="Sort releases" className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg hover:bg-accent">
                      <ArrowUpDown className="h-4 w-4" />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-48">
                    <DropdownMenuLabel>Indexer</DropdownMenuLabel>
                    <DropdownMenuSeparator />
                    <DropdownMenuCheckboxItem
                      checked={indexerFilter.length === 0}
                      onCheckedChange={() => setIndexerFilter([])}
                      onSelect={(e) => e.preventDefault()}
                    >
                      All Indexers
                    </DropdownMenuCheckboxItem>
                    {indexers.map((idx) => (
                      <DropdownMenuCheckboxItem
                        key={idx}
                        checked={indexerFilter.includes(idx)}
                        onCheckedChange={() => setIndexerFilter((prev) => (
                          prev.includes(idx) ? prev.filter((x) => x !== idx) : [...prev, idx]
                        ))}
                        onSelect={(e) => e.preventDefault()}
                      >
                        {idx}
                      </DropdownMenuCheckboxItem>
                    ))}
                    <DropdownMenuSeparator />
                    <DropdownMenuLabel>Quality</DropdownMenuLabel>
                    <DropdownMenuSeparator />
                    <DropdownMenuCheckboxItem
                      checked={qualityFilter.length === 0}
                      onCheckedChange={() => setQualityFilter([])}
                      onSelect={(e) => e.preventDefault()}
                    >
                      All Qualities
                    </DropdownMenuCheckboxItem>
                    {qualities.map((q) => (
                      <DropdownMenuCheckboxItem
                        key={q}
                        checked={qualityFilter.includes(q)}
                        onCheckedChange={() => setQualityFilter((prev) => (
                          prev.includes(q) ? prev.filter((x) => x !== q) : [...prev, q]
                        ))}
                        onSelect={(e) => e.preventDefault()}
                      >
                        {q}
                      </DropdownMenuCheckboxItem>
                    ))}
                    {languageFacets.length > 0 && (
                      <>
                        <DropdownMenuSeparator />
                        <DropdownMenuLabel>Language</DropdownMenuLabel>
                        <DropdownMenuSeparator />
                        <DropdownMenuCheckboxItem
                          checked={languageFilter.length === 0}
                          onCheckedChange={() => setLanguageFilter([])}
                          onSelect={(e) => e.preventDefault()}
                        >
                          All Languages
                        </DropdownMenuCheckboxItem>
                        {languageFacets.map((lang) => (
                          <DropdownMenuCheckboxItem
                            key={lang}
                            checked={languageFilter.includes(lang)}
                            onCheckedChange={() => setLanguageFilter((prev) => (
                              prev.includes(lang) ? prev.filter((x) => x !== lang) : [...prev, lang]
                            ))}
                            onSelect={(e) => e.preventDefault()}
                          >
                            {lang}
                          </DropdownMenuCheckboxItem>
                        ))}
                      </>
                    )}
                    {showSeasonPackFilter && (
                      <>
                        <DropdownMenuSeparator />
                        <DropdownMenuLabel>Type</DropdownMenuLabel>
                        <DropdownMenuSeparator />
                        <DropdownMenuRadioGroup
                          value={seasonPackFilter}
                          onValueChange={(v) => setSeasonPackFilter(v as typeof seasonPackFilter)}
                        >
                          <DropdownMenuRadioItem value="any" onSelect={(e) => e.preventDefault()}>
                            Any
                          </DropdownMenuRadioItem>
                          <DropdownMenuRadioItem value="seasonPack" onSelect={(e) => e.preventDefault()}>
                            Season Pack
                          </DropdownMenuRadioItem>
                          <DropdownMenuRadioItem value="singleEpisode" onSelect={(e) => e.preventDefault()}>
                            Single Episode
                          </DropdownMenuRadioItem>
                        </DropdownMenuRadioGroup>
                      </>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>

              {/* Sort controls + count */}
              <div className="flex items-center gap-1 flex-wrap text-xs">
                <span className="text-muted-foreground mr-1">Sort:</span>
                {(['quality', 'size', 'seeders', 'age', ...(hasCfScores ? ['customFormatScore'] as const : [])] as SortKey[]).map((key) => (
                  <Button
                    aria-pressed={activeSortKey === key}
                    key={key}
                    variant={activeSortKey === key ? 'secondary' : 'ghost'}
                    size="sm"
                    className="h-6 px-2 text-xs"
                    onClick={() => handleSort(key)}
                  >
                    {SORT_LABELS[key]}
                    {activeSortKey === key && (
                      <ArrowUpDown className="ml-1 h-3 w-3" />
                    )}
                  </Button>
                ))}
                <span className="ml-auto text-muted-foreground">
                  {hasActiveFilters
                    ? `${filteredAndSorted.length} / ${releases.length}`
                    : `${releases.length} results`}
                </span>
              </div>
            </div>

            {/* Release list */}
            <div className="space-y-1.5">
              {filteredAndSorted.length === 0 ? (
                <div className="text-center py-8 text-muted-foreground text-sm">
                  No releases match filters
                </div>
              ) : (
                filteredAndSorted.map((release) => {
                  const isRejected = release.rejected;
                  const isTorrent = release.protocol === 'torrent';
                  const rowGrab = rowGrabs[release.guid] as RowGrab | undefined;
                  const infoUrl = release.infoUrl;
                  return (
                    <div
                      key={release.guid}
                      className={`rounded-lg border p-2.5 text-sm space-y-1.5 ${isRejected ? 'opacity-60 border-destructive/30' : ''
                        }`}
                    >
                      <div className="flex items-start gap-2">
                        <div className="flex-1 min-w-0">
                          <p className="text-xs font-medium leading-tight break-all line-clamp-2">
                            {release.title}
                          </p>
                        </div>
                        {/* Action buttons */}
                        <div className="flex items-center gap-1 shrink-0">
                          {/* Copy indexer page URL */}
                          {isTorrent && infoUrl && (
                            <button
                              className="min-w-[28px] min-h-[28px] flex items-center justify-center rounded hover:bg-accent text-muted-foreground hover:text-foreground"
                              title="Copy indexer page URL"
                              aria-label={`Copy indexer page URL: ${release.title}`}
                              onClick={() => copyToClipboard(infoUrl)}
                            >
                              <Copy className="h-3.5 w-3.5" />
                            </button>
                          )}
                          {/* Open indexer page in new tab */}
                          {isTorrent && infoUrl && (
                            <a
                              href={infoUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="min-w-[28px] min-h-[28px] flex items-center justify-center rounded hover:bg-accent text-muted-foreground hover:text-foreground"
                              title="Open indexer page in new tab"
                              aria-label={`Open indexer page in new tab: ${release.title}`}
                            >
                              <ExternalLink className="h-3.5 w-3.5" />
                            </a>
                          )}
                          {/* Add to download queue; then, as in Sonarr's list, whether it was grabbed */}
                          <button
                            className={`min-w-[28px] min-h-[28px] flex items-center justify-center rounded hover:bg-accent disabled:opacity-50 ${
                              rowGrab?.status === 'grabbed' ? 'text-emerald-500 light:text-emerald-700 disabled:opacity-100'
                                : rowGrab?.status === 'failed' ? 'text-destructive'
                                  : 'text-muted-foreground hover:text-foreground'
                            }`}
                            title={rowGrab?.status === 'grabbed' ? 'Added to download queue'
                              : rowGrab?.status === 'failed' ? `${rowGrab.error ?? 'Grab failed'}. Try again`
                                : 'Add to download queue'}
                            onClick={() => handleGrab(release)}
                            disabled={rowGrab?.status === 'grabbing' || rowGrab?.status === 'grabbed'}
                            aria-label={`${rowGrab?.status === 'grabbed' ? 'Added to download queue'
                              : rowGrab?.status === 'failed' ? `Grab failed: ${rowGrab.error ?? 'Grab failed'}. Add to download queue`
                                : 'Add to download queue'}: ${release.title}`}
                          >
                            {rowGrab?.status === 'grabbing' ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : rowGrab?.status === 'grabbed' ? (
                              <Check className="h-3.5 w-3.5" />
                            ) : rowGrab?.status === 'failed' ? (
                              <AlertTriangle className="h-3.5 w-3.5" />
                            ) : (
                              <Download className="h-3.5 w-3.5" />
                            )}
                          </button>
                          {/* Override and add to download queue (Manual grab; Lidarr: another download client) */}
                          <button
                            className="min-w-[28px] min-h-[28px] flex items-center justify-center rounded hover:bg-accent text-muted-foreground hover:text-foreground disabled:opacity-50"
                            title="Override and add to download queue"
                            aria-label={`Override and add to download queue: ${release.title}`}
                            onClick={() => openOverride(release)}
                            disabled={rowGrab?.status === 'grabbing'}
                          >
                            <SlidersHorizontal className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <Badge
                          variant={isRejected ? 'destructive' : 'default'}
                          className="text-[10px]"
                        >
                          {release.quality?.quality?.name || 'Unknown'}
                        </Badge>
                        {protocolBadge(release.protocol)}
                        {hasCfScores && cfScoreBadge(
                          release.customFormatScore ?? 0,
                          release.customFormats?.map((f) => f.name),
                        )}
                        <span className="flex items-center gap-0.5 text-xs text-muted-foreground">
                          <HardDrive className="h-3 w-3" />
                          {formatBytes(release.size)}
                        </span>
                        {release.protocol === 'torrent' && (
                          <span className="flex items-center gap-0.5 text-xs text-muted-foreground">
                            <Users className="h-3 w-3" />
                            {release.seeders ?? 0}/{release.leechers ?? 0}
                          </span>
                        )}
                        <span className="flex items-center gap-0.5 text-xs text-muted-foreground">
                          <Clock className="h-3 w-3" />
                          {release.age}d
                        </span>
                        {release.indexer && (
                          <span className="text-xs text-muted-foreground">{release.indexer}</span>
                        )}
                        {release.releaseGroup && (
                          <Badge variant="outline" className="text-[10px]">{release.releaseGroup}</Badge>
                        )}
                        {languageChips(release.languages)}
                      </div>
                      {isRejected && release.rejections?.length > 0 && (
                        <div className="flex items-start gap-1 text-xs text-destructive">
                          <ShieldAlert className="h-3 w-3 mt-0.5 shrink-0" />
                          <span className="line-clamp-2">{release.rejections.join('; ')}</span>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </>
        )}
      </div>

      {/* Override download client dialog */}
      <Dialog open={overrideRelease !== null} onOpenChange={(v) => { if (!v) setOverrideRelease(null); }}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Override Download Client</DialogTitle>
          </DialogHeader>
          <div className="py-2">
            {overrideRelease && (
              <p className="text-xs text-muted-foreground mb-3 line-clamp-2">{overrideRelease.title}</p>
            )}
            {loadingClients ? (
              <div className="space-y-2">
                {[...Array(3)].map((_, i) => (
                  <Skeleton key={i} className="h-10 rounded-lg" />
                ))}
              </div>
            ) : downloadClients.length === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-4">No download clients found</p>
            ) : (
              <div className="space-y-1.5">
                {downloadClients.map((client) => (
                  <button
                    aria-pressed={selectedClientId === client.id}
                    key={client.id}
                    onClick={() => setSelectedClientId(client.id)}
                    className={`w-full flex items-center justify-between gap-3 rounded-lg border px-3 py-2.5 text-sm transition-colors ${selectedClientId === client.id
                      ? 'border-primary bg-primary/10'
                      : 'hover:bg-accent'
                      }`}
                  >
                    <span className="min-w-0 truncate text-left font-medium">{client.name}</span>
                    <div className="flex shrink-0 items-center gap-2">
                      <Badge variant="outline" className="text-[10px] capitalize">{client.protocol}</Badge>
                      {selectedClientId === client.id && (
                        <Check className="h-4 w-4 text-primary" />
                      )}
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setOverrideRelease(null)}>
              Cancel
            </Button>
            <Button
              onClick={handleOverrideGrab}
              disabled={overriding || loadingClients || downloadClients.length === 0}
            >
              {overriding ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <Download className="mr-2 h-4 w-4" />
              )}
              {selectedClientId ? 'Grab with Override' : 'Grab (Default)'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>

    {hasManualGrab && (
      <GrabAnywayDialog
        service={service as 'sonarr' | 'radarr'}
        release={confirmRelease}
        onCancel={() => setConfirmRelease(null)}
        onChooseManually={() => {
          const release = confirmRelease;
          setConfirmRelease(null);
          if (release) openManual(release);
        }}
        onGrabAnyway={() => {
          const release = confirmRelease;
          setConfirmRelease(null);
          if (release) void grabFromList(release, searchContext);
        }}
      />
    )}
    {hasManualGrab && manual && (
      <ManualGrabSheet
        key={manual.key}
        service={service as 'sonarr' | 'radarr'}
        instanceId={instanceId}
        open={manualOpen}
        release={manual.release}
        searched={searched}
        downloadClients={downloadClients}
        onClose={() => setManualOpen(false)}
        onGrab={postGrab}
        onFullScreenChange={setFullScreen}
        onSearchAgain={doSearch}
      />
    )}
    </>
  );
}
