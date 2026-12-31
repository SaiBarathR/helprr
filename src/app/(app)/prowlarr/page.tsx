'use client';

import { useRouteViewState } from '@/lib/hooks/use-route-view-state';

import { useEffect, useRef, useState, useMemo } from 'react';
import { useSearchParams } from 'next/navigation';
import { useRestorableInfiniteQuery as useInfiniteQuery } from '@/lib/hooks/use-restorable-infinite-query';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { jsonFetcher, ensureArray, ApiError } from '@/lib/query-fetch';
import { isQueryOffline } from '@/lib/network-error';
import { Button } from '@/components/ui/button';
import { PullToRefresh } from '@/components/ui/pull-to-refresh';
import { Badge } from '@/components/ui/badge';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Tooltip as UITooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Checkbox } from '@/components/ui/checkbox';
import { ActiveFilterBar } from '@/components/ui/active-filter-bar';
import { ResponsiveMenu, ResponsiveMenuCheckboxItem } from '@/components/ui/responsive-menu';
import {
  Drawer,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
  DrawerDescription,
} from '@/components/ui/drawer';
import {
  RefreshCw,
  Loader2,
  Trash2,
  CheckCircle,
  XCircle,
  Search,
  Download,
  Database,
  Info,
  Copy,
  MoreVertical,
  Power,
  AlertTriangle,
  ChevronDown,
  ListChecks,
} from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import dynamic from 'next/dynamic';
import { fmtNum } from '@/components/widgets/prowlarr-stats-shared';
import { Skeleton } from '@/components/ui/skeleton';
import { QuickContextMenu } from '@/components/ui/quick-context-menu';
import { HistoryEventIcon, historyEventLabel } from './history-events';
import { HISTORY_FILTERS, HistoryFilterBar, historyActiveFilters, type HistoryFilterValue, type HistorySort } from './history-filters';
import { useCan } from '@/components/permission-provider';
import { useAppRouter } from '@/components/layout/navigation-provider';
import { IndexerSheet, BlockedStatusDetails, formatDate, getActiveBlockedStatus } from './indexer-sheet';
import { NO_STATS_FILTERS, prowlarrStatsQuery, type DateRange, type StatsFilters } from './prowlarr-stats-query';
import { StatsFilterMenu, statsActiveFilters } from './stats-filters';
import { prowlarrTagsQuery } from './prowlarr-tags-query';
import { SearchTab } from './search-tab';
import { ApplicationsTab } from './applications-tab';
import { refreshProwlarrHealth, useIndexerActions, useIndexersWithPending, type IndexerActions } from './use-indexer-actions';
import { formatDate as formatShortDate, formatTime as formatDisplayTime, localDateStamp } from '@/lib/date-format';
import { pollCommand } from '@/lib/arr-command';
import { useUIStore } from '@/lib/store';
import { useCloseOnBack } from '@/lib/overlay-history';
import { DEFAULT_PROWLARR_INDEXER_VIEW } from '@/lib/prowlarr-indexer-view';
import { applyIndexerView, hasIndexerFilters } from './indexer-list';
import { IndexerToolbar, indexerActiveFilters } from './indexer-toolbar';
import { IndexerBulkBar } from './indexer-bulk-bar';
import { IndexerProxiesSection } from './indexer-proxies';

// Recharts is heavy and only the Stats tab renders charts, so load the chart
// module on demand (client-only) instead of bundling it into the page chunk.
const StatsBarChart = dynamic(() => import('./stats-bar-chart'), {
  ssr: false,
  loading: () => <Skeleton className="h-40 w-full rounded-lg" />,
});
import {
  isProwlarrTestAllResponse,
  isProwlarrIndexerBlocked,
  type ProwlarrAppProfile,
  type ProwlarrIndexerSummary,
  type ProwlarrIndexerStatus,
  type ProwlarrTestAllResponse,
  type ProwlarrHistoryRecord,
  type ProwlarrHistoryResponse,
  type ProwlarrUserAgentStat,
  type ProwlarrHostStat,
} from '@/lib/prowlarr-client';
import type { HealthCheck } from '@/types/arr';
import { PageTitle } from '@/components/layout/page-title';

/**
 * Format an ISO 8601 timestamp into a localized short time string, with the day
 * in front when it is not today: history can be read oldest first, a month back.
 *
 * @param iso - The ISO 8601 timestamp string to format.
 * @returns The time portion formatted according to the user's locale (e.g., "3:05 PM", or "Oct 25 3:05 PM" on another day).
 */
function formatTime(iso: string): string {
  const time = formatDisplayTime(iso);
  const date = new Date(iso);
  if (Number.isNaN(date.getTime()) || localDateStamp(date) === localDateStamp()) return time;
  return `${formatShortDate(date, { month: 'short', day: 'numeric' })} ${time}`;
}

/**
 * Map a Prowlarr category id to a human-readable category label.
 *
 * @param id - Category id as a number or numeric string
 * @returns `Movies`, `Audio`, `TV`, `XXX`, `Books`, or `Other` for known category groups; otherwise the numeric id as a string
 */
function categoryLabel(id: number | string): string {
  const num = typeof id === 'string' ? parseInt(id, 10) : id;
  const first = Math.floor(num / 1000);
  const map: Record<number, string> = { 2: 'Movies', 3: 'Audio', 5: 'TV', 6: 'XXX', 7: 'Books', 8: 'Other' };
  return map[first] ?? String(num);
}

/**
 * Map a category identifier to a Tailwind CSS utility string representing its color and background.
 *
 * @param id - Category identifier (number or numeric string); the function groups identifiers by their thousand-place (e.g., 2000, "3001")
 * @returns A space-separated string of CSS utility classes for background and text color corresponding to the category, or muted styles when the category is unknown
 */
function categoryColor(id: number | string): string {
  const num = typeof id === 'string' ? parseInt(id, 10) : id;
  const first = Math.floor(num / 1000);
  const map: Record<number, string> = {
    2: 'bg-blue-500/20 text-blue-400',
    3: 'bg-purple-500/20 text-purple-400',
    5: 'bg-green-500/20 text-green-400',
    6: 'bg-pink-500/20 text-pink-400',
    7: 'bg-amber-500/20 text-amber-400',
    8: 'bg-muted text-muted-foreground',
  };
  return map[first] ?? 'bg-muted text-muted-foreground';
}

/**
 * Render a small colored status dot representing an indexer's current state.
 *
 * @param indexer - The indexer whose enabled state is used to determine the dot.
 * @param statuses - Array of indexer status objects; used to determine if the indexer is currently blocked.
 * @returns A JSX element: a small colored dot indicating the indexer state — amber for "Disabled", red for "Blocked" (disabledTill still active), or green for "Enabled".
 */
function IndexerStatusDot({ indexer, statuses }: { indexer: ProwlarrIndexerSummary; statuses: ProwlarrIndexerStatus[] }) {
  if (!indexer.enable) {
    return <span className="w-2 h-2 rounded-full bg-amber-500 shrink-0" title="Disabled" />;
  }
  const status = getActiveBlockedStatus(indexer.id, statuses);
  if (status && isProwlarrIndexerBlocked(status)) {
    return <span className="w-2 h-2 rounded-full bg-red-500 shrink-0" title="Blocked" />;
  }
  return <span className="w-2 h-2 rounded-full bg-green-500 shrink-0" title="Enabled" />;
}

function BlockedStatusTrigger({ status }: { status: ProwlarrIndexerStatus }) {
  return (
    <Popover>
      <UITooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="h-5 w-5 rounded-full text-rose-400 hover:text-rose-300 hover:bg-rose-500/10"
              aria-label="Show blocked indexer details"
            >
              <Info className="h-3 w-3" />
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent
          side="top"
          align="start"
          sideOffset={8}
          className="app-glass-overlay hidden md:block max-w-80 rounded-lg border border-border bg-popover p-3 text-popover-foreground shadow-lg"
        >
          <BlockedStatusDetails status={status} />
        </TooltipContent>
      </UITooltip>
      <PopoverContent align="start" sideOffset={8} className="w-80 max-w-[calc(100vw-2rem)] p-3 md:hidden">
        <BlockedStatusDetails status={status} />
      </PopoverContent>
    </Popover>
  );
}

const HEALTH_ORDER: Record<string, number> = { error: 0, warning: 1, notice: 2 };
const HEALTH_LABEL: Record<string, string> = { error: 'Error', warning: 'Warning', notice: 'Notice' };

/**
 * Prowlarr's own health warnings (failing indexers, apps that fail to sync, a
 * proxy that is down), errors first. Renders nothing when all is well or the
 * check cannot be read.
 */
function ProwlarrHealthBanner() {
  const queryClient = useQueryClient();
  const canManage = useCan('prowlarr.manage');
  const [checking, setChecking] = useState(false);
  const healthQuery = useQuery({
    queryKey: ['prowlarr', 'health'],
    queryFn: jsonFetcher<HealthCheck[]>('/api/prowlarr/health'),
    select: ensureArray,
    staleTime: 60_000,
    // Health changes on its own (an indexer starts failing), so poll while the
    // page is open; TanStack pauses this while the tab is hidden.
    refetchInterval: 60_000,
  });
  const checks = (healthQuery.data ?? [])
    .filter((check) => check.type in HEALTH_ORDER && check.message)
    .sort((a, b) => HEALTH_ORDER[a.type] - HEALTH_ORDER[b.type]);
  if (checks.length === 0) return null;

  // Prowlarr reruns its checks on a schedule and after changes; this runs
  // them now (after fixing an indexer, say) and reads them once they finish.
  async function recheck() {
    setChecking(true);
    try {
      const res = await fetch('/api/prowlarr/command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'CheckHealth' }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || typeof data.id !== 'number') {
        toast.error(typeof data.error === 'string' ? data.error : 'Health check failed');
        return;
      }
      const status = await pollCommand('prowlarr', data.id);
      if (status === 'completed') toast.success('Health checked');
      else if (status === 'timeout') toast('The health check is still running', { description: 'The warnings update when it finishes.' });
      else toast.error('Health check failed');
    } catch {
      toast.error('Health check failed');
    } finally {
      setChecking(false);
      await queryClient.invalidateQueries({ queryKey: ['prowlarr', 'health'] });
    }
  }

  return (
    <div role="status" aria-label="Prowlarr health" className="mt-4 flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2.5">
      <div className="min-w-0 flex-1 space-y-2">
      {checks.map((check, index) => (
        <div key={`${check.source}-${index}`} className="flex items-start gap-2 text-xs">
          <AlertTriangle
            className={`h-3.5 w-3.5 shrink-0 mt-0.5 ${check.type === 'error' ? 'text-rose-400' : 'text-amber-400'}`}
            aria-label={HEALTH_LABEL[check.type]}
          />
          <p className="min-w-0 [overflow-wrap:anywhere]">
            {check.message}
            {check.wikiUrl && (
              <>
                {' '}
                <a
                  href={check.wikiUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-primary hover:underline whitespace-nowrap"
                >
                  Learn more
                </a>
              </>
            )}
          </p>
        </div>
      ))}
      </div>
      {canManage && (
        <Button
          variant="ghost"
          size="sm"
          className="relative touch-target -my-1 h-8 shrink-0 gap-1.5 px-2 text-xs"
          onClick={() => void recheck()}
          disabled={checking}
        >
          {checking ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
          Re-check
        </Button>
      )}
    </div>
  );
}

/**
 * Render the Indexers tab UI for viewing, testing, and deleting Prowlarr indexers.
 *
 * Renders a loading state, error message, or a list of configured indexers with status,
 * protocol/priority/privacy metadata, and per-indexer Test and Delete actions. Includes
 * a confirmation dialog for deletion and handles API interactions for fetching indexers/status,
 * testing an indexer, and deleting an indexer.
 *
 * @returns A JSX element representing the Indexers tab UI.
 */

function IndexersTab({ actions, onOpen, toolbar }: {
  actions: IndexerActions;
  onOpen: (id: number) => void;
  /** Sync All and Test All, run by the page. */
  toolbar: { syncing: boolean; testingAll: boolean; onSyncAll: () => void; onTestAll: () => void };
}) {
  const canManage = useCan('prowlarr.manage');
  const { testingId, deletingId, pendingEdits, setConfirmDelete, handleTest, handleToggle } = actions;
  const view = useUIStore((state) => state.prowlarrIndexerView);
  const setView = useUIStore((state) => state.setProwlarrIndexerView);
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<number>>(() => new Set());

  const indexersQuery = useQuery({
    queryKey: ['prowlarr', 'indexers'],
    queryFn: jsonFetcher<ProwlarrIndexerSummary[]>('/api/prowlarr/indexers'),
    select: ensureArray,
  });
  // Status is best-effort, like the old Promise.allSettled: a failure here just
  // means no "Blocked" dots, never an error screen for the whole tab.
  const statusQuery = useQuery({
    queryKey: ['prowlarr', 'status'],
    queryFn: jsonFetcher<ProwlarrIndexerStatus[]>('/api/prowlarr/status'),
    select: ensureArray,
  });

  const tagsQuery = useQuery(prowlarrTagsQuery);
  const profilesQuery = useQuery({
    queryKey: ['prowlarr', 'appprofile'],
    queryFn: jsonFetcher<ProwlarrAppProfile[]>('/api/prowlarr/appprofile'),
    select: ensureArray,
    staleTime: 5 * 60_000,
  });
  const tags = tagsQuery.data ?? [];
  const profiles = profilesQuery.data ?? [];

  const indexers = useIndexersWithPending(indexersQuery.data, pendingEdits);
  const statusData = statusQuery.data;
  const statuses = useMemo(() => statusData ?? [], [statusData]);
  const shown = useMemo(() => applyIndexerView(indexers, statuses, view), [indexers, statuses, view]);
  // Actions reach only what is selected and still shown, never a row a
  // filter has hidden since it was picked.
  const selected = shown.filter((indexer) => selectedIds.has(indexer.id));
  const allSelected = shown.length > 0 && selected.length === shown.length;
  const filtered = hasIndexerFilters(view);

  // A saved tag or app profile Prowlarr no longer has would hide every
  // indexer with no chip to clear it; once the lists load, drop it.
  const tagsData = tagsQuery.data;
  const profilesData = profilesQuery.data;
  useEffect(() => {
    if (tagsData && view.tags.some((id) => !tagsData.some((tag) => tag.id === id))) {
      setView({ tags: view.tags.filter((id) => tagsData.some((tag) => tag.id === id)) });
    }
    if (profilesData && view.appProfiles.some((id) => !profilesData.some((profile) => profile.id === id))) {
      setView({ appProfiles: view.appProfiles.filter((id) => profilesData.some((profile) => profile.id === id)) });
    }
  }, [tagsData, profilesData, view.tags, view.appProfiles, setView]);

  function exitSelection() {
    setSelectionMode(false);
    setSelectedIds(new Set());
  }
  useCloseOnBack(selectionMode, exitSelection);

  function toggleSelected(id: number) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  // Rendered while the list loads or fails too, so Sync All and Test All
  // stay where they are.
  const toolbarRow = (
    <IndexerToolbar
      view={view}
      setView={setView}
      indexers={indexers}
      tags={tags}
      profiles={profiles}
      canManage={!!canManage}
      {...toolbar}
    />
  );

  if (indexersQuery.isLoading) {
    return (
      <>
        {toolbarRow}
        <div className="flex items-center justify-center py-20">
          <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
        </div>
      </>
    );
  }

  const offline = isQueryOffline(indexersQuery);
  if (offline || indexersQuery.isError) {
    return (
      <>
        {toolbarRow}
        <div className="rounded-xl bg-card p-8 text-center text-muted-foreground">
          <p>{offline ? "You're offline" : 'Failed to load indexers'}</p>
          <p className="text-sm mt-2">
            {offline ? 'Indexers load again when the connection returns.' : 'Make sure Prowlarr is configured in Settings.'}
          </p>
        </div>
      </>
    );
  }

  return (
    <>
      {toolbarRow}

      <ActiveFilterBar
        filters={indexerActiveFilters(view, setView, tags, profiles)}
        onClearAll={() => setView({ ...DEFAULT_PROWLARR_INDEXER_VIEW, sort: view.sort, sortDirection: view.sortDirection })}
      />

      {/* The count and Select share one row, as on Activity's queue. */}
      <div className="flex min-h-8 items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          {filtered ? `${shown.length} of ${indexers.length}` : indexers.length} indexer{indexers.length !== 1 ? 's' : ''}
        </p>
        {canManage && indexers.length > 0 && (
          <Button
            variant={selectionMode ? 'default' : 'ghost'}
            size="sm"
            className="relative touch-target h-8 md:h-11"
            onClick={() => (selectionMode ? exitSelection() : setSelectionMode(true))}
            aria-pressed={selectionMode}
          >
            <ListChecks className="h-4 w-4" />
            {selectionMode ? 'Done' : 'Select'}
          </Button>
        )}
      </div>

      {indexers.length === 0 ? (
        <div className="rounded-xl bg-card p-8 text-center text-muted-foreground">
          No indexers configured.
        </div>
      ) : shown.length === 0 ? (
        <div className="rounded-xl bg-card p-8 text-center text-muted-foreground">
          No indexers match these filters.
        </div>
      ) : (
        <div className="rounded-xl bg-card overflow-hidden divide-y divide-border/50">
          {shown.map((indexer) => {
            const blockedStatus = getActiveBlockedStatus(indexer.id, statuses);
            const isSelected = selectedIds.has(indexer.id);
            return (
              <QuickContextMenu
                key={indexer.id}
                label={`Actions for ${indexer.name}`}
                disabled={selectionMode}
                groups={[
                  {
                    id: 'select',
                    actions: canManage
                      ? [{
                          id: 'select',
                          label: 'Select',
                          icon: <ListChecks className="h-4 w-4" />,
                          onSelect: () => {
                            setSelectionMode(true);
                            setSelectedIds((prev) => new Set(prev).add(indexer.id));
                          },
                        }]
                      : [],
                  },
                  {
                    id: 'manage',
                    actions: canManage
                      ? [
                          {
                            id: 'test-indexer',
                            label: 'Test indexer',
                            icon: <CheckCircle className="h-4 w-4" />,
                            pending: testingId === indexer.id,
                            onSelect: () => void handleTest(indexer.id),
                          },
                          {
                            id: 'toggle-indexer',
                            label: indexer.enable ? 'Disable indexer' : 'Enable indexer',
                            icon: <Power className="h-4 w-4" />,
                            pending: pendingEdits.has(indexer.id),
                            onSelect: () => void handleToggle(indexer, !indexer.enable),
                          },
                          {
                            id: 'delete-indexer',
                            label: 'Delete indexer',
                            icon: <Trash2 className="h-4 w-4" />,
                            pending: deletingId === indexer.id,
                            destructive: true,
                            onSelect: () => setConfirmDelete({ id: indexer.id, name: indexer.name }),
                          },
                        ]
                      : [],
                  },
                ]}
              >
                <div className={`relative px-4 py-3 flex items-center gap-3 ${selectionMode && isSelected ? 'bg-primary/10' : ''}`}>
                  {selectionMode && <Checkbox checked={isSelected} tabIndex={-1} aria-hidden className="pointer-events-none" />}
                  <IndexerStatusDot indexer={indexer} statuses={statuses} />
                  <div className="flex-1 min-w-0">
                    {/* Stretched over the row; the row's own controls sit above it. */}
                    <button
                      type="button"
                      data-context-menu-row
                      onClick={() => (selectionMode ? toggleSelected(indexer.id) : onOpen(indexer.id))}
                      aria-pressed={selectionMode ? isSelected : undefined}
                      className="block max-w-full truncate text-left text-sm font-medium after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset"
                    >
                      {indexer.name}
                    </button>
                    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 mt-0.5">
                    <Badge
                      variant="outline"
                      className={`text-[10px] px-1.5 py-0 ${indexer.protocol === 'torrent' ? 'border-green-500/50 text-green-400' : 'border-blue-500/50 text-blue-400'}`}
                    >
                      {indexer.protocol}
                    </Badge>
                    <span className="text-[11px] text-muted-foreground">
                      Priority: {indexer.priority}
                    </span>
                    {indexer.privacy && (
                      <span className="text-[11px] text-muted-foreground capitalize">{indexer.privacy}</span>
                    )}
                    {blockedStatus && (
                      <>
                        <Badge
                          variant="outline"
                          className="text-[10px] px-1.5 py-0 border-rose-500/40 text-rose-400"
                        >
                          Blocked
                        </Badge>
                        {!selectionMode && (
                          <span className="relative z-10">
                            <BlockedStatusTrigger status={blockedStatus} />
                          </span>
                        )}
                      </>
                    )}
                    </div>
                  </div>
                  {canManage && !selectionMode && (
                    <div className="relative z-10 flex items-center gap-1 shrink-0">
                      <Switch
                        checked={indexer.enable}
                        onCheckedChange={(enable) => void handleToggle(indexer, enable)}
                        disabled={pendingEdits.has(indexer.id)}
                        aria-label={`${indexer.name} enabled`}
                        className="mr-1"
                      />
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-8 px-2 text-xs"
                        onClick={() => handleTest(indexer.id)}
                        disabled={testingId === indexer.id}
                      >
                        {testingId === indexer.id ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-label="Testing" />
                        ) : (
                          'Test'
                        )}
                      </Button>
                      {/* Delete lives behind the menu, not one slip away from Test. */}
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-8 w-8"
                            aria-label={`More actions for ${indexer.name}`}
                            disabled={deletingId === indexer.id}
                          >
                            {deletingId === indexer.id ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <MoreVertical className="h-4 w-4" />
                            )}
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem
                            variant="destructive"
                            onClick={() => setConfirmDelete({ id: indexer.id, name: indexer.name })}
                          >
                            <Trash2 className="h-4 w-4" /> Delete indexer
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  )}
                </div>
              </QuickContextMenu>
            );
          })}
        </div>
      )}

      {selectionMode && (
        <IndexerBulkBar
          selected={selected}
          allSelected={allSelected}
          onToggleAll={() => setSelectedIds(allSelected ? new Set() : new Set(shown.map((indexer) => indexer.id)))}
          onCancel={exitSelection}
          onDeleted={exitSelection}
          tags={tags}
          profiles={profiles}
          actions={actions}
        />
      )}
    </>
  );
}

// ── Stats Tab ────────────────────────────────────────────────────────────────

const DATE_RANGES: { label: string; value: DateRange }[] = [
  { label: '7d', value: '7d' },
  { label: '30d', value: '30d' },
  { label: '90d', value: '90d' },
  { label: 'All', value: 'all' },
];

interface StatCardProps {
  label: string;
  value: string;
  icon: React.ReactNode;
  iconBg: string;
}

/**
 * Renders a compact statistic card with an icon, label, and value.
 *
 * @param label - Short uppercase label describing the metric
 * @param value - Primary value to display (formatted string or number)
 * @param icon - Visual icon or element shown in the left icon area
 * @param iconBg - CSS class(es) applied to the icon container for background styling
 * @returns A JSX element representing the statistic card
 */
function StatCard({ label, value, icon, iconBg }: StatCardProps) {
  return (
    <div className="rounded-xl bg-card border border-border p-3 sm:p-4 flex items-center gap-3">
      <div className={`rounded-lg p-2 shrink-0 ${iconBg}`}>
        {icon}
      </div>
      <div className="min-w-0">
        <p className="text-[10px] font-medium text-muted-foreground uppercase tracking-widest leading-none mb-1">{label}</p>
        <p className="text-xl sm:text-2xl font-bold tabular-nums tracking-tight">{value}</p>
      </div>
    </div>
  );
}

/**
 * Render the Stats tab showing Prowlarr metrics, controls, and visualizations.
 *
 * Displays a date-range selector, summary stat cards, and multiple charts (response time, failure rate,
 * queries by indexer, grabs by indexer, and user-agent metrics). Shows loading placeholders while data
 * is being fetched and an error or empty-state card when appropriate.
 *
 * @returns A React element containing the stats UI and charts for the selected date range.
 */
function StatsTab() {
  const [dateRange, setDateRange] = useRouteViewState<DateRange>('dateRange', '7d');
  const [filters, setFilters] = useRouteViewState<StatsFilters>('statsFilters', NO_STATS_FILTERS);
  const queryClient = useQueryClient();

  // The shared caches the indexer list and the Apps tab fill; the menu just has fewer choices while they load.
  const indexersQuery = useQuery({
    queryKey: ['prowlarr', 'indexers'],
    queryFn: jsonFetcher<ProwlarrIndexerSummary[]>('/api/prowlarr/indexers'),
    select: ensureArray,
  });
  const tagsQuery = useQuery(prowlarrTagsQuery);
  const filterIndexers = useMemo(
    () => [...(indexersQuery.data ?? [])].sort((a, b) => a.name.localeCompare(b.name)),
    [indexersQuery.data],
  );
  const filterTags = tagsQuery.data ?? [];
  // A tag deleted in Prowlarr since it was picked would fail the whole request,
  // and an indexer deleted since would leave a nameless chip over empty stats.
  const appliedFilters = {
    ...filters,
    tags: tagsQuery.data ? filters.tags.filter((id) => filterTags.some((tag) => tag.id === id)) : filters.tags,
    indexers: indexersQuery.data
      ? filters.indexers.filter((id) => filterIndexers.some((indexer) => indexer.id === id))
      : filters.indexers,
  };

  const statsQuery = useQuery(prowlarrStatsQuery(dateRange, appliedFilters));
  const activeFilters = statsActiveFilters(appliedFilters, setFilters, filterIndexers, filterTags);

  const stats = statsQuery.data ?? null;
  const loading = statsQuery.isLoading;

  const indexers = stats?.indexers ?? [];
  const userAgents: ProwlarrUserAgentStat[] = stats?.userAgents ?? [];
  const hosts: ProwlarrHostStat[] = stats?.hosts ?? [];

  const totalQueries = indexers.reduce((a, i) => a + i.numberOfQueries + i.numberOfRssQueries + i.numberOfAuthQueries, 0);
  const totalGrabs = indexers.reduce((a, i) => a + i.numberOfGrabs, 0);
  const totalFailed = indexers.reduce((a, i) => a + i.numberOfFailedQueries + i.numberOfFailedRssQueries, 0);

  const responseData = [...indexers]
    .sort((a, b) => b.averageResponseTime - a.averageResponseTime)
    .map((i) => ({ name: i.indexerName, Response: Math.round(i.averageResponseTime) }));

  const failureData = indexers
    .filter((i) => i.numberOfFailedQueries > 0 || i.numberOfFailedRssQueries > 0)
    .map((i) => {
      const total = Math.max(i.numberOfQueries + i.numberOfRssQueries, 1);
      const failed = i.numberOfFailedQueries + i.numberOfFailedRssQueries;
      return { name: i.indexerName, 'Failure %': parseFloat(((failed / total) * 100).toFixed(1)) };
    })
    .sort((a, b) => b['Failure %'] - a['Failure %']);

  const queriesData = [...indexers]
    .sort((a, b) => (b.numberOfQueries + b.numberOfRssQueries) - (a.numberOfQueries + a.numberOfRssQueries))
    .map((i) => ({
      name: i.indexerName,
      Search: i.numberOfQueries,
      RSS: i.numberOfRssQueries,
      Auth: i.numberOfAuthQueries,
    }));

  const grabsData = indexers
    .filter((i) => i.numberOfGrabs > 0)
    .map((i) => ({ name: i.indexerName, Grabs: i.numberOfGrabs }))
    .sort((a, b) => b.Grabs - a.Grabs);

  const uaQueryData = userAgents
    .filter((u) => u.numberOfQueries > 0)
    .map((u) => ({ name: u.userAgent || 'Unknown', Queries: u.numberOfQueries }))
    .sort((a, b) => b.Queries - a.Queries)
    .slice(0, 10);

  const uaGrabData = userAgents
    .filter((u) => u.numberOfGrabs > 0)
    .map((u) => ({ name: u.userAgent || 'Unknown', Grabs: u.numberOfGrabs }))
    .sort((a, b) => b.Grabs - a.Grabs)
    .slice(0, 10);

  const hostQueryData = hosts
    .filter((h) => h.numberOfQueries > 0)
    .map((h) => ({ name: h.host || 'Unknown', Queries: h.numberOfQueries }))
    .sort((a, b) => b.Queries - a.Queries)
    .slice(0, 10);

  const hostGrabData = hosts
    .filter((h) => h.numberOfGrabs > 0)
    .map((h) => ({ name: h.host || 'Unknown', Grabs: h.numberOfGrabs }))
    .sort((a, b) => b.Grabs - a.Grabs)
    .slice(0, 10);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        {/* Date range pill selector */}
        <div className="flex bg-card border border-border rounded-lg p-1 gap-0.5 w-fit">
          {DATE_RANGES.map((r) => (
            <button
              aria-pressed={dateRange === r.value}
              key={r.value}
              onClick={() => setDateRange(r.value)}
              className={`px-4 py-1.5 rounded-md text-xs font-semibold transition-all ${dateRange === r.value
                ? 'bg-primary text-primary-foreground shadow-sm'
                : 'text-muted-foreground hover:text-foreground'
                }`}
            >
              {r.label}
            </button>
          ))}
        </div>
        <StatsFilterMenu filters={appliedFilters} onChange={setFilters} indexers={filterIndexers} tags={filterTags} />
      </div>
      <ActiveFilterBar filters={activeFilters} onClearAll={() => setFilters(NO_STATS_FILTERS)} />

      {/* Below the filters, so a filter that broke the request can still be changed. */}
      {statsQuery.isError ? (
        <div className="rounded-xl bg-card border border-border p-8 text-center text-muted-foreground">
          <p>Failed to load stats</p>
          {activeFilters.length > 0 && (
            <Button
              variant="outline"
              size="sm"
              className="mt-3"
              onClick={() => {
                setFilters(NO_STATS_FILTERS);
                // A tag deleted in Prowlarr is the usual cause; the next list leaves it out.
                void queryClient.invalidateQueries({ queryKey: prowlarrTagsQuery.queryKey });
              }}
            >
              Clear filters
            </Button>
          )}
        </div>
      ) : loading ? (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="rounded-xl bg-card border border-border p-4 h-[72px] animate-pulse" />
          ))}
        </div>
      ) : (
        <>
          {/* Summary stat cards */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <StatCard
              label="Indexers"
              value={fmtNum(indexers.length)}
              icon={<Database className="h-4 w-4 text-sky-400" />}
              iconBg="bg-sky-500/10"
            />
            <StatCard
              label="Queries"
              value={fmtNum(totalQueries)}
              icon={<Search className="h-4 w-4 text-violet-400" />}
              iconBg="bg-violet-500/10"
            />
            <StatCard
              label="Grabs"
              value={fmtNum(totalGrabs)}
              icon={<Download className="h-4 w-4 text-emerald-400" />}
              iconBg="bg-emerald-500/10"
            />
            <StatCard
              label="Failed"
              value={fmtNum(totalFailed)}
              icon={<XCircle className="h-4 w-4 text-rose-400" />}
              iconBg="bg-rose-500/10"
            />
          </div>

          {/* Response Time */}
          {responseData.length > 0 && (
            <div className="rounded-xl bg-card border border-border overflow-hidden">
              <div className="px-4 pt-4 pb-2">
                <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-widest">Response Time</p>
              </div>
              <div className="px-2 pb-3">
                <StatsBarChart
                  data={responseData}
                  minHeight={180}
                  xTickFormatter={(v) => `${v}ms`}
                  bars={[{ dataKey: 'Response', fill: 'var(--hpr-cyan)', radius: [0, 4, 4, 0] }]}
                />
              </div>
            </div>
          )}

          {/* Failure Rate */}
          {failureData.length > 0 && (
            <div className="rounded-xl bg-card border border-border overflow-hidden">
              <div className="px-4 pt-4 pb-2">
                <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-widest">Failure Rate</p>
              </div>
              <div className="px-2 pb-3">
                <StatsBarChart
                  data={failureData}
                  minHeight={120}
                  xTickFormatter={(v) => `${v}%`}
                  bars={[{ dataKey: 'Failure %', fill: 'var(--hpr-rose)', radius: [0, 4, 4, 0] }]}
                />
              </div>
            </div>
          )}

          {/* Queries by Indexer */}
          {queriesData.length > 0 && (
            <div className="rounded-xl bg-card border border-border overflow-hidden">
              <div className="px-4 pt-4 pb-2 flex items-center gap-3">
                <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-widest">Queries by Indexer</p>
                <div className="flex items-center gap-3 ml-auto">
                  {[
                    { color: 'var(--hpr-violet)', label: 'Search' },
                    { color: 'var(--hpr-amber)', label: 'RSS' },
                    { color: 'var(--hpr-rose)', label: 'Auth' },
                  ].map(({ color, label }) => (
                    <span key={label} className="flex items-center gap-1 text-[10px] text-muted-foreground">
                      <span className="w-2 h-2 rounded-sm shrink-0" style={{ background: color }} />
                      {label}
                    </span>
                  ))}
                </div>
              </div>
              <div className="px-2 pb-3">
                <StatsBarChart
                  data={queriesData}
                  minHeight={180}
                  xTickFormatter={fmtNum}
                  bars={[{ dataKey: 'Search', stackId: 'q', fill: 'var(--hpr-violet)' }, { dataKey: 'RSS', stackId: 'q', fill: 'var(--hpr-amber)' }, { dataKey: 'Auth', stackId: 'q', fill: 'var(--hpr-rose)', radius: [0, 4, 4, 0] }]}
                />
              </div>
            </div>
          )}

          {/* Grabs by Indexer */}
          {grabsData.length > 0 && (
            <div className="rounded-xl bg-card border border-border overflow-hidden">
              <div className="px-4 pt-4 pb-2">
                <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-widest">Grabs by Indexer</p>
              </div>
              <div className="px-2 pb-3">
                <StatsBarChart
                  data={grabsData}
                  minHeight={120}
                  xTickFormatter={fmtNum}
                  bars={[{ dataKey: 'Grabs', fill: 'var(--hpr-green)', radius: [0, 4, 4, 0] }]}
                />
              </div>
            </div>
          )}

          {/* User Agent — Queries */}
          {uaQueryData.length > 0 && (
            <div className="rounded-xl bg-card border border-border overflow-hidden">
              <div className="px-4 pt-4 pb-2">
                <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-widest">User Agent — Queries</p>
              </div>
              <div className="px-2 pb-3">
                <StatsBarChart
                  data={uaQueryData}
                  minHeight={160}
                  xTickFormatter={fmtNum}
                  bars={[{ dataKey: 'Queries', fill: 'var(--hpr-violet)', radius: [0, 4, 4, 0] }]}
                />
              </div>
            </div>
          )}

          {/* User Agent — Grabs */}
          {uaGrabData.length > 0 && (
            <div className="rounded-xl bg-card border border-border overflow-hidden">
              <div className="px-4 pt-4 pb-2">
                <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-widest">User Agent — Grabs</p>
              </div>
              <div className="px-2 pb-3">
                <StatsBarChart
                  data={uaGrabData}
                  minHeight={160}
                  xTickFormatter={fmtNum}
                  bars={[{ dataKey: 'Grabs', fill: 'var(--hpr-green)', radius: [0, 4, 4, 0] }]}
                />
              </div>
            </div>
          )}

          {/* Host — Queries */}
          {hostQueryData.length > 0 && (
            <div className="rounded-xl bg-card border border-border overflow-hidden">
              <div className="px-4 pt-4 pb-2">
                <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-widest">Host — Queries</p>
              </div>
              <div className="px-2 pb-3">
                <StatsBarChart
                  data={hostQueryData}
                  minHeight={120}
                  xTickFormatter={fmtNum}
                  bars={[{ dataKey: 'Queries', fill: 'var(--hpr-violet)', radius: [0, 4, 4, 0] }]}
                />
              </div>
            </div>
          )}

          {/* Host — Grabs */}
          {hostGrabData.length > 0 && (
            <div className="rounded-xl bg-card border border-border overflow-hidden">
              <div className="px-4 pt-4 pb-2">
                <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-widest">Host — Grabs</p>
              </div>
              <div className="px-2 pb-3">
                <StatsBarChart
                  data={hostGrabData}
                  minHeight={120}
                  xTickFormatter={fmtNum}
                  bars={[{ dataKey: 'Grabs', fill: 'var(--hpr-green)', radius: [0, 4, 4, 0] }]}
                />
              </div>
            </div>
          )}

          {indexers.length === 0 && (
            <div className="rounded-xl bg-card border border-border p-10 text-center">
              <p className="text-sm text-muted-foreground">
                {activeFilters.length > 0 ? 'No stats for this period and these filters.' : 'No stats for this period.'}
              </p>
            </div>
          )}
        </>
      )}
    </div>
  );
}

// ── History Tab ──────────────────────────────────────────────────────────────

/**
 * Parses a comma-separated string of category IDs into an array of integers.
 *
 * @param raw - A comma-separated list of category IDs (e.g., "1,2,3"); may be `undefined` or empty.
 * @returns An array of integers parsed from `raw`; invalid or non-numeric entries are omitted.
 */
function parseCategoryIds(raw: string | undefined): number[] {
  if (!raw) return [];
  return raw.split(',').map((s) => parseInt(s.trim(), 10)).filter((n) => !isNaN(n));
}

/**
 * Shows a drawer with detailed information for a selected Prowlarr history record.
 *
 * Renders a Drawer containing the record's event type, success state, top-level fields
 * (Indexer, Indexer ID, Date) and all key/value data fields; renders URL values as links.
 *
 * @param record - The history record to display; when `null` the drawer is closed.
 * @param onClose - Callback invoked when the drawer is dismissed.
 * @param indexerMap - Map of indexer IDs to human-readable indexer names used to resolve the record's indexer.
 * @returns A Drawer element presenting the provided history record's details (or a closed Drawer when `record` is `null`).
 */
function HistoryDrawer({
  record,
  onClose,
  indexerMap,
}: {
  record: ProwlarrHistoryRecord | null;
  onClose: () => void;
  indexerMap: Record<number, string>;
}) {
  const indexerName = record ? (indexerMap[record.indexerId] ?? record.indexer ?? `ID ${record.indexerId}`) : '';

  return (
    <Drawer open={!!record} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DrawerContent>
        <DrawerHeader>
          <DrawerTitle className="text-sm break-all leading-snug">
            {indexerName || 'History Detail'}
          </DrawerTitle>
          <DrawerDescription>{record ? formatDate(record.date) : ''}</DrawerDescription>
        </DrawerHeader>
        {record && (
          <div className="px-4 pb-8 flex-1 min-h-0 overflow-y-auto space-y-3">
            {/* Event type + success badge */}
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-[10px] px-2 py-1 rounded-full bg-muted text-muted-foreground">
                {historyEventLabel(record.eventType)}
              </span>
              {record.successful !== undefined && (
                <span className={`text-[10px] px-2 py-1 rounded-full font-medium ${record.successful ? 'bg-green-500/10 text-green-400' : 'bg-rose-500/10 text-rose-400'
                  }`}>
                  {record.successful ? 'Successful' : 'Failed'}
                </span>
              )}
            </div>

            {/* Top-level fields */}
            <div className="rounded-lg bg-muted/30 overflow-hidden divide-y divide-border/40">
              {([
                ['Indexer', indexerName],
                ['Indexer ID', String(record.indexerId)],
                ['Date', formatDate(record.date)],
              ] as [string, string][]).map(([label, value]) => (
                <div key={label} className="flex gap-3 px-3 py-2">
                  <span className="text-[11px] text-muted-foreground w-28 shrink-0">{label}</span>
                  <span className="text-[11px] break-all">{value}</span>
                </div>
              ))}
            </div>

            {/* All data fields */}
            {Object.keys(record.data ?? {}).length > 0 && (
              <div className="rounded-lg bg-muted/30 overflow-hidden divide-y divide-border/40">
                {Object.entries(record.data).map(([key, value]) => {
                  if (value === '' || value === undefined) return null;
                  const isUrl = key === 'url' && String(value).startsWith('http');
                  return (
                    <div key={key} className="flex gap-3 px-3 py-2">
                      <span className="text-[11px] text-muted-foreground w-28 shrink-0 capitalize">{key}</span>
                      {isUrl ? (
                        <a
                          href={String(value)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-[11px] text-primary break-all hover:underline"
                        >
                          {String(value)}
                        </a>
                      ) : (
                        <span className="text-[11px] break-all">{String(value)}</span>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </DrawerContent>
    </Drawer>
  );
}

/**
 * Renders the History tab UI for Prowlarr, showing a filterable, paginated list of history records and a detail drawer.
 *
 * Fetches indexer names and history records, supports filter pills, incremental "Load More" pagination, loading and error states, and opens a drawer with record details when an item is selected.
 *
 * @returns The History tab as a React element
 */
function HistoryTab({ indexerId, onIndexerChange }: {
  /** Only this indexer's rows; null for all. Held by the page so the indexer sheet's See all can set it. */
  indexerId: number | null;
  onIndexerChange: (id: number | null) => void;
}) {
  const [selectedRecord, setSelectedRecord] = useState<ProwlarrHistoryRecord | null>(null);
  const [activeFilter, setActiveFilter] = useRouteViewState<HistoryFilterValue>('activeFilter', '');
  const [sort, setSort] = useRouteViewState<HistorySort>('historySort', 'newest');

  const PAGE_SIZE = 20;

  // Reuse the shared indexers cache (dedups with IndexersTab) to build the
  // id→name map; failure is non-fatal — records just fall back to record.indexer.
  const indexersQuery = useQuery({
    queryKey: ['prowlarr', 'indexers'],
    queryFn: jsonFetcher<ProwlarrIndexerSummary[]>('/api/prowlarr/indexers'),
    select: ensureArray,
  });
  const indexerMap = useMemo(() => {
    const map: Record<number, string> = {};
    for (const idx of indexersQuery.data ?? []) map[idx.id] = idx.name;
    return map;
  }, [indexersQuery.data]);

  // Changing the filter is a new key → fresh page 1 with its own loading state.
  // Every indexer, disabled ones too: their old rows are still in history.
  const indexerOptions = useMemo(
    () => [...(indexersQuery.data ?? [])].sort((a, b) => a.name.localeCompare(b.name)),
    [indexersQuery.data],
  );
  const indexerLabel = indexerId === null ? 'All indexers' : indexerMap[indexerId] ?? `Indexer ${indexerId}`;

  const historyQuery = useInfiniteQuery({
    queryKey: ['prowlarr', 'history', activeFilter, indexerId, sort],
    queryFn: async ({ pageParam, signal }) => {
      // A filter saved before its pill went away falls back to All.
      const f = HISTORY_FILTERS.find((x) => x.value === activeFilter) ?? HISTORY_FILTERS[0];
      const params = new URLSearchParams({ page: String(pageParam), pageSize: String(PAGE_SIZE) });
      if (indexerId !== null) params.set('indexerId', String(indexerId));
      if (sort === 'oldest') params.set('sort', 'oldest');
      if (f.eventType) params.set('eventType', f.eventType);
      if (f.successful !== undefined) params.set('successful', f.successful);
      const res = await fetch(`/api/prowlarr/history?${params}`, { signal });
      if (!res.ok) throw new ApiError(res.status, `GET /api/prowlarr/history → ${res.status}`);
      return (await res.json()) as ProwlarrHistoryResponse;
    },
    initialPageParam: 1,
    getNextPageParam: (lastPage, allPages) =>
      allPages.length * PAGE_SIZE < (lastPage.totalRecords || 0) ? allPages.length + 1 : undefined,
  });

  const records = useMemo(
    () => historyQuery.data?.pages.flatMap((pg) => pg.records ?? []) ?? [],
    [historyQuery.data],
  );
  const totalRecords = historyQuery.data?.pages.at(-1)?.totalRecords ?? 0;
  const loading = historyQuery.isLoading;
  const loadingMore = historyQuery.isFetchingNextPage;

  const copyHistoryValue = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(`${label} copied`);
    } catch {
      toast.error('Copy failed');
    }
  };

  return (
    <div className="space-y-3">
      <HistoryFilterBar
        summary={!loading && !historyQuery.isError && records.length > 0 && `Showing ${records.length} of ${totalRecords} records`}
        activeFilter={activeFilter}
        onFilterChange={setActiveFilter}
        indexerId={indexerId}
        indexerOptions={indexerOptions}
        onIndexerChange={onIndexerChange}
        sort={sort}
        onSortChange={setSort}
      />
      <ActiveFilterBar
        filters={historyActiveFilters({ activeFilter, onFilterChange: setActiveFilter, indexerId, indexerLabel, onIndexerChange })}
        onClearAll={() => {
          setActiveFilter('');
          onIndexerChange(null);
        }}
      />

      {loading ? (
        <div className="flex items-center justify-center py-16">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      ) : historyQuery.isError ? (
        <div className="rounded-xl bg-card border border-border p-8 text-center text-muted-foreground">
          Failed to load history
        </div>
      ) : records.length === 0 ? (
        <div className="rounded-xl bg-card border border-border p-8 text-center text-muted-foreground">
          No records for this filter.
        </div>
      ) : (
        <>
          <div className="rounded-xl bg-card border border-border overflow-hidden divide-y divide-border/50">
            {records.map((record) => {
              const d = record.data ?? {};
              const query = d.query || record.query || d?.grabTitle || '';
              const queryType = d?.queryType || d?.grabMethod || '';
              const source = d.source;
              const elapsed = d.elapsedTime;
              const categoryIds = parseCategoryIds(d.categories);
              const uniqueCategories = [...new Set(categoryIds.map((id) => categoryLabel(id)))];

              return (
                <QuickContextMenu
                  key={record.id}
                  label={`Actions for ${query || indexerMap[record.indexerId] || 'history record'}`}
                  groups={[
                    {
                      id: 'record',
                      actions: [
                        {
                          id: 'view-details',
                          label: 'View details',
                          icon: <Info className="h-4 w-4" />,
                          onSelect: () => setSelectedRecord(record),
                        },
                        ...(query
                          ? [{
                              id: 'copy-query',
                              label: 'Copy query',
                              icon: <Copy className="h-4 w-4" />,
                              onSelect: () => void copyHistoryValue(query, 'Query'),
                            }]
                          : []),
                        {
                          id: 'copy-json',
                          label: 'Copy record JSON',
                          icon: <Copy className="h-4 w-4" />,
                          onSelect: () => void copyHistoryValue(JSON.stringify(record, null, 2), 'Record JSON'),
                        },
                      ],
                    },
                  ]}
                >
                  <button
                    onClick={() => setSelectedRecord(record)}
                    className="w-full px-4 py-3 flex items-start gap-2.5 text-left hover:bg-accent/50 transition-colors"
                  >
                  <div className="mt-0.5 shrink-0">
                    <HistoryEventIcon eventType={record.eventType} successful={record.successful} />
                  </div>
                  <div className="flex-1 min-w-0 space-y-1">
                    {/* Query + queryType badge */}
                    <div className="flex items-center gap-1.5">
                      {query ? <span className="min-w-0 flex-1 text-sm font-medium truncate">{query}</span> : null}
                      {queryType && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-muted text-muted-foreground font-mono shrink-0">
                          {queryType}
                        </span>
                      )}
                    </div>
                    {/* Category chips */}
                    {uniqueCategories.length > 0 && (
                      <div className="flex items-center gap-1 flex-wrap">
                        {uniqueCategories.slice(0, 3).map((cat) => (
                          <span
                            key={cat}
                            className={`text-[10px] px-1.5 py-0.5 rounded font-medium ${categoryColor(categoryIds.find((id) => categoryLabel(id) === cat) ?? 0)}`}
                          >
                            {cat}
                          </span>
                        ))}
                      </div>
                    )}
                    {/* Source · Indexer · elapsed · time */}
                    <div className="flex items-center gap-1 text-[11px] text-muted-foreground flex-wrap">
                      {[source, indexerMap[record.indexerId] ?? record.indexer ?? null, elapsed ? `${elapsed}ms` : null, formatTime(record.date)]
                        .filter(Boolean)
                        .map((item, i) => (
                          <span key={i} className="flex items-center gap-1">
                            {i > 0 && <span className="opacity-30">·</span>}
                            <span className="truncate max-w-[110px]">{item}</span>
                          </span>
                        ))}
                    </div>
                  </div>
                  </button>
                </QuickContextMenu>
              );
            })}
          </div>

          {records.length < totalRecords && (
            <Button
              variant="outline"
              className="w-full"
              onClick={() => historyQuery.fetchNextPage()}
              disabled={loadingMore}
            >
              {loadingMore ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  Loading...
                </>
              ) : (
                `Load More (${totalRecords - records.length} remaining)`
              )}
            </Button>
          )}
        </>
      )}

      <HistoryDrawer record={selectedRecord} onClose={() => setSelectedRecord(null)} indexerMap={indexerMap} />
    </div>
  );
}

/**
 * Renders the Prowlarr management page with top-level actions and tabs for Indexers, Stats, and History.
 *
 * Provides action buttons to Sync All and Test All indexers, and renders the IndexersTab,
 * StatsTab, and HistoryTab within a tabbed interface.
 *
 * @returns The Prowlarr management page React element.
 */

export default function ProwlarrPage() {
  const queryClient = useQueryClient();
  const canManage = useCan('prowlarr.manage');
  // Manage includes search, as the search routes have it.
  const canSearch = useCan('prowlarr.search') || canManage;
  const [syncing, setSyncing] = useState(false);
  const [testingAll, setTestingAll] = useState(false);
  const [testAllResults, setTestAllResults] = useState<ProwlarrTestAllResponse | null>(null);
  const [testAllIndexerNames, setTestAllIndexerNames] = useState<Record<number, string>>({});
  const actions = useIndexerActions();
  const [tab, setTab] = useState('indexers');
  const [historyIndexerId, setHistoryIndexerId] = useState<number | null>(null);
  const { confirmDelete, setConfirmDelete, deletingId, handleDelete } = actions;

  // ?indexer=<id> opens the sheet, so a link from global search works. Local
  // state renders first because useSearchParams catches up a render later.
  // The URL is replaced, not pushed: the sheet's own history entry (see
  // overlay-history) is what Back closes, and a pushed URL under it would
  // leave a dead entry once the sheet closed itself.
  const router = useAppRouter();
  const urlParam = useSearchParams().get('indexer');
  const urlIndexerId = urlParam && /^\d{1,10}$/.test(urlParam) ? Number(urlParam) : null;
  const [sheetIndexerId, setSheetIndexerId] = useState(urlIndexerId);
  const [seenUrlIndexerId, setSeenUrlIndexerId] = useState(urlIndexerId);
  if (urlIndexerId !== seenUrlIndexerId) {
    setSeenUrlIndexerId(urlIndexerId);
    setSheetIndexerId(urlIndexerId);
  }

  // The indexer whose opening replace may still be on its way: until the URL
  // shows it, a close has to replace too, after it, or it would land late
  // and reopen the sheet.
  const openingIndexerId = useRef<number | null>(null);
  useEffect(() => {
    if (urlIndexerId !== null) openingIndexerId.current = null;
  }, [urlIndexerId]);

  function openIndexerSheet(id: number) {
    setSheetIndexerId(id);
    openingIndexerId.current = id;
    router.replace(`/prowlarr?indexer=${id}`, { scroll: false });
  }

  // `toTop` starts a new view at the top (See all opens another tab), where a
  // scroll:false replace would bring back the list's saved offset.
  function closeIndexerSheet(toTop = false) {
    setSheetIndexerId(null);
    if (urlIndexerId === null && openingIndexerId.current === null) {
      if (toTop) window.scrollTo({ top: 0, behavior: 'instant' });
      return;
    }
    openingIndexerId.current = null;
    router.replace('/prowlarr', { scroll: toTop });
  }

  const sheetIndexersQuery = useQuery({
    queryKey: ['prowlarr', 'indexers'],
    queryFn: jsonFetcher<ProwlarrIndexerSummary[]>('/api/prowlarr/indexers'),
    select: ensureArray,
    enabled: sheetIndexerId !== null,
  });
  const sheetStatusQuery = useQuery({
    queryKey: ['prowlarr', 'status'],
    queryFn: jsonFetcher<ProwlarrIndexerStatus[]>('/api/prowlarr/status'),
    select: ensureArray,
    enabled: sheetIndexerId !== null,
  });
  const sheetIndexers = useIndexersWithPending(sheetIndexersQuery.data, actions.pendingEdits);
  const sheetIndexer = sheetIndexers.find((indexer) => indexer.id === sheetIndexerId) ?? null;

  /**
   * Send a named Prowlarr command to the API and update a loading flag during the request.
   *
   * Shows a success toast when the server responds OK, or an error toast when the request fails
   * or the server returns an error payload.
   *
   * @param name - The command name to send to the Prowlarr API
   * @param label - Human-readable label used in toast messages
   * @param setter - Callback to set a boolean loading state while the request is in progress
   */
  async function sendCommand(name: string, label: string, setter: (v: boolean) => void) {
    setter(true);
    try {
      const res = await fetch('/api/prowlarr/command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      });
      if (res.ok) {
        toast.success(`${label} command sent`);
        refreshProwlarrHealth(queryClient);
      } else {
        const data = await res.json();
        toast.error(data.error || `${label} failed`);
      }
    } catch {
      toast.error(`${label} failed`);
    } finally {
      setter(false);
    }
  }

  /**
   * Initiates a "test all indexers" request for Prowlarr and manages UI feedback.
   *
   * Sends a POST to /api/prowlarr/indexers/testall, shows a success toast when all indexers pass,
   * shows a pass/fail summary when some indexers fail, opens a dialog with failed indexer details,
   * and ensures the testing-all state is set while the operation is in progress and cleared when complete.
   */
  async function handleTestAll() {
    setTestingAll(true);
    try {
      const res = await fetch('/api/prowlarr/indexers/testall', { method: 'POST' });
      const data = await res.json().catch(() => ({}));

      if (res.ok) {
        if (!isProwlarrTestAllResponse(data)) {
          toast.error('Unexpected Test All response');
          return;
        }

        if (data.hasFailures) {
          toast.error(`${data.passed} passed, ${data.failed} failed`);
          // The results are already available. Names are optional decoration
          // and must not hold the dialog closed on a slow connection.
          setTestAllIndexerNames({});
          setTestAllResults(data);

          try {
            // Reuse the shared indexers cache (IndexersTab/HistoryTab) instead of
            // a fresh fetch; returns cached when fresh, fetches otherwise.
            const indexerData = await queryClient.fetchQuery({
              queryKey: ['prowlarr', 'indexers'],
              queryFn: jsonFetcher<ProwlarrIndexerSummary[]>('/api/prowlarr/indexers'),
            });
            if (Array.isArray(indexerData)) {
              setTestAllIndexerNames(Object.fromEntries(
                indexerData
                  .filter((indexer): indexer is ProwlarrIndexerSummary => (
                    !!indexer
                    && typeof indexer === 'object'
                    && typeof (indexer as ProwlarrIndexerSummary).id === 'number'
                    && typeof (indexer as ProwlarrIndexerSummary).name === 'string'
                  ))
                  .map((indexer) => [indexer.id, indexer.name])
              ));
            } else {
              setTestAllIndexerNames({});
            }
          } catch {
            setTestAllIndexerNames({});
          }

        } else {
          setTestAllResults(null);
          setTestAllIndexerNames({});
          toast.success('Test All complete');
        }
      } else {
        toast.error(data.error || 'Test All failed');
      }
    } catch {
      toast.error('Test All failed');
    } finally {
      setTestingAll(false);
      // A test run can change blocked status and health; refresh both.
      void queryClient.invalidateQueries({ queryKey: ['prowlarr', 'status'] });
      refreshProwlarrHealth(queryClient);
    }
  }

  return (
    <div className="animate-content-in">
      <PullToRefresh onRefresh={() => queryClient.invalidateQueries({ queryKey: ['prowlarr'] })} />
      <Dialog
        open={!!testAllResults}
        onOpenChange={(open) => {
          if (!open) {
            setTestAllResults(null);
            setTestAllIndexerNames({});
          }
        }}
      >
        {/* A column so a long failure list scrolls under a fixed header and close button. */}
        <DialogContent className="flex max-w-lg flex-col overflow-hidden">
          <DialogHeader>
            <DialogTitle>Test All Results</DialogTitle>
            <DialogDescription>
              {testAllResults
                ? `${testAllResults.passed} passed, ${testAllResults.failed} failed during the latest Prowlarr test run.`
                : 'Latest test-all results.'}
            </DialogDescription>
          </DialogHeader>

          <div className="-mx-6 min-h-0 flex-1 space-y-3 overflow-y-auto px-6">
            {testAllResults?.results.filter((result) => !result.isValid).map((result) => (
              <div key={result.id} className="rounded-lg border border-border/60 bg-card px-3 py-2">
                <div className="flex items-center justify-between gap-3">
                  <p className="min-w-0 text-sm font-medium [overflow-wrap:anywhere]">
                    {testAllIndexerNames[result.id] ?? `Indexer ID ${result.id}`}
                  </p>
                  <Badge variant="outline" className="border-rose-500/40 text-rose-400">
                    Failed
                  </Badge>
                </div>
                <div className="mt-2 space-y-1.5">
                  {result.validationFailures.length > 0 ? result.validationFailures.map((failure, index) => (
                    <p key={`${result.id}-${index}`} className="text-xs text-muted-foreground">
                      {failure.errorMessage}
                    </p>
                  )) : (
                    <p className="text-xs text-muted-foreground">Unknown validation failure.</p>
                  )}
                </div>
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>

      <IndexerSheet
        indexer={sheetIndexer}
        statuses={sheetStatusQuery.data ?? []}
        canManage={!!canManage}
        actions={actions}
        onClose={() => closeIndexerSheet()}
        onSeeAllHistory={(id) => {
          // From the top, where the filter shows which indexer this is.
          closeIndexerSheet(true);
          setHistoryIndexerId(id);
          setTab('history');
        }}
      />

      {/* The shared confirm: it opens on Cancel. This one opened on the red
          Delete (first in the row), so Enter right after the menu deleted. */}
      <ConfirmDialog
        open={!!confirmDelete}
        onOpenChange={(v) => !v && setConfirmDelete(null)}
        title="Delete indexer?"
        description={`Are you sure you want to delete “${confirmDelete?.name ?? ''}”? This cannot be undone.`}
        confirmLabel="Delete"
        destructive
        busy={!!deletingId}
        onConfirm={async () => {
          if (!confirmDelete) return;
          const deleted = await handleDelete(confirmDelete.id);
          if (deleted && sheetIndexerId === confirmDelete.id) closeIndexerSheet();
        }}
      />

      <PageTitle>Prowlarr</PageTitle>
      {/* Tabs */}
      <Tabs value={tab} onValueChange={setTab}>
        <div className="page-toolbar page-toolbar-flush [--flush-pb:0.5rem] app-chrome-bar bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/80">
          <TabsList variant="segmented">
            <TabsTrigger value="indexers">Indexers</TabsTrigger>
            <TabsTrigger value="stats">Stats</TabsTrigger>
            <TabsTrigger value="history">History</TabsTrigger>
            {canSearch && <TabsTrigger value="search">Search</TabsTrigger>}
            <TabsTrigger value="apps">Apps</TabsTrigger>
          </TabsList>
        </div>

        <ProwlarrHealthBanner />

        {/* Sync/Test controls live inside the Indexers tab, below the sticky
            tabs header, so nothing renders above the page header. */}
        <TabsContent value="indexers" className="mt-4 space-y-3">
          <IndexersTab
            actions={actions}
            onOpen={openIndexerSheet}
            toolbar={{
              syncing,
              testingAll,
              onSyncAll: () => void sendCommand('ApplicationIndexerSync', 'Sync All', setSyncing),
              onTestAll: () => void handleTestAll(),
            }}
          />
        </TabsContent>

        <TabsContent value="stats" className="mt-4">
          <StatsTab />
        </TabsContent>

        <TabsContent value="history" className="mt-4">
          <HistoryTab indexerId={historyIndexerId} onIndexerChange={setHistoryIndexerId} />
        </TabsContent>

        {canSearch && (
          <TabsContent value="search" className="mt-4">
            <SearchTab />
          </TabsContent>
        )}

        <TabsContent value="apps" className="mt-4">
          <ApplicationsTab />
          <IndexerProxiesSection canManage={!!canManage} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
