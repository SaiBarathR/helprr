'use client';

import { useRouteViewState } from '@/lib/hooks/use-route-view-state';

import * as React from 'react';
import type { DateRange } from 'react-day-picker';
import { useQueryClient } from '@tanstack/react-query';
import { useUIStore } from '@/lib/store';
import { queryKeys } from '@/lib/query-keys';
import { PullToRefresh } from '@/components/ui/pull-to-refresh';
import { useCan } from '@/components/permission-provider';
import { DateRangeSelect } from '@/components/widgets/widget-filter-controls';
import { useInsightsResource, toDateKey, type InsightsRange } from '@/components/insights/insights-shared';
import { shiftDayKey } from '@/lib/insights';
import { KpiRow } from '@/components/insights/kpi-row';
import { ServiceHealthStrip } from '@/components/insights/service-health-strip';
import dynamic from 'next/dynamic';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useActiveTabInView } from '@/lib/hooks/use-active-tab-in-view';
import { LibraryGapsCard } from '@/components/insights/library-gaps-card';
import { StorageInsightsCard } from '@/components/insights/storage-insights-card';
import { SeedingEconomicsCard } from '@/components/insights/seeding-economics-card';

// These four cards pull in recharts (heavy); load them on demand (client-only)
// so the chart lib stays out of the insights page's initial chunk.
const chartCardSkeleton = () => <Skeleton className="h-64 w-full rounded-xl" />;
const LibraryGrowthCard = dynamic(
  () => import('@/components/insights/library-growth-card').then((m) => m.LibraryGrowthCard),
  { ssr: false, loading: chartCardSkeleton },
);
const DownloadSuccessCard = dynamic(
  () => import('@/components/insights/download-success-card').then((m) => m.DownloadSuccessCard),
  { ssr: false, loading: chartCardSkeleton },
);
const DownloadPipelineCard = dynamic(
  () => import('@/components/insights/download-pipeline-card').then((m) => m.DownloadPipelineCard),
  { ssr: false, loading: chartCardSkeleton },
);
const TopIndexersCard = dynamic(
  () => import('@/components/insights/top-indexers-card').then((m) => m.TopIndexersCard),
  { ssr: false, loading: chartCardSkeleton },
);
import { WatchStatsSection } from '@/components/insights/watch-stats-section';
import { JellyfinLibrariesCard } from '@/components/insights/jellyfin-libraries-card';
import { TechnicalBreakdownCard, type MediaAnalysisKindFilter } from '@/components/insights/technical-breakdown-card';
import { QualityScoreCard } from '@/components/insights/quality-score-card';
import { FileExplorerCard } from '@/components/insights/file-explorer-card';
import type { ServicesStatsResponse } from '@/types/service-stats';
import { PageTitle } from '@/components/layout/page-title';
import { PageSpinner } from '@/components/ui/page-spinner';

function keyToDate(key: string): Date {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d);
}

function daysBetween(fromKey: string, toKey: string): number {
  const a = keyToDate(fromKey).getTime();
  const b = keyToDate(toKey).getTime();
  return Math.max(1, Math.round((b - a) / 86_400_000) + 1);
}

type InsightsTabId = 'library' | 'downloads' | 'storage' | 'analysis' | 'watching';

const TAB_LABELS: Record<InsightsTabId, string> = {
  library: 'Library',
  downloads: 'Downloads',
  storage: 'Storage',
  analysis: 'Analysis',
  watching: 'Watching',
};

const subscribeToNothing = () => () => {};

/** An installed app can stay open for days: look at the date again now and then, and on return. */
function subscribeToDay(onChange: () => void): () => void {
  const timer = setInterval(onChange, 60_000);
  document.addEventListener('visibilitychange', onChange);
  return () => {
    clearInterval(timer);
    document.removeEventListener('visibilitychange', onChange);
  };
}
const currentDay = () => toDateKey(new Date());

export default function InsightsPage() {
  // The server's day can differ from the browser's (time zones), so the server
  // renders no range at all, only what loading.tsx shows.
  const isClient = React.useSyncExternalStore(subscribeToNothing, () => true, () => false);
  return isClient ? <Insights /> : <PageSpinner />;
}

function Insights() {
  const insightsDateFrom = useUIStore((s) => s.insightsDateFrom);
  const insightsDateTo = useUIStore((s) => s.insightsDateTo);
  const setInsightsDateRange = useUIStore((s) => s.setInsightsDateRange);

  const canMovies = useCan('movies.view');
  const canSeries = useCan('series.view');
  const canMusic = useCan('music.view');
  const canProwlarr = useCan('prowlarr.view');
  const canJellyfin = useCan('jellyfin.view');
  const canWatchStats = useCan('jellyfin.stats');
  const canTorrents = useCan('torrents.view');

  const todayKey = React.useSyncExternalStore(subscribeToDay, currentDay, currentDay);

  // Resolve the active range, defaulting to the last 30 days when unset.
  const { from, to } = React.useMemo(() => {
    const toKey = insightsDateTo ?? todayKey;
    const fromKey = insightsDateFrom ?? shiftDayKey(todayKey, -29);
    return { from: fromKey <= toKey ? fromKey : toKey, to: toKey };
  }, [insightsDateFrom, insightsDateTo, todayKey]);

  const range: InsightsRange = React.useMemo(
    () => ({ from, to, days: daysBetween(from, todayKey) }),
    [from, to, todayKey]
  );

  const calendarValue: DateRange = React.useMemo(
    () => ({ from: keyToDate(from), to: keyToDate(to) }),
    [from, to]
  );

  const handleRangeChange = React.useCallback(
    (next: DateRange) => {
      if (!next.from) return;
      const fromKey = toDateKey(next.from);
      const toKey = next.to ? toDateKey(next.to) : fromKey;
      setInsightsDateRange(fromKey, toKey);
    },
    [setInsightsDateRange]
  );

  const { data: stats, loading: statsLoading } = useInsightsResource<ServicesStatsResponse>('/api/services/stats');

  const showLibrary = canMovies || canSeries || canMusic;
  // Library gaps spans both libraries, so the endpoint requires read access to both.
  const canGaps = canSeries && canMovies;

  // Only tabs with at least one permitted card are offered.
  const tabs = React.useMemo(() => {
    const list: InsightsTabId[] = [];
    if (showLibrary || canGaps || canJellyfin) list.push('library');
    if (showLibrary || canProwlarr) list.push('downloads');
    if (showLibrary || canTorrents) list.push('storage');
    // Media analysis reads *arr file metadata, so it needs at least one video library.
    if (canMovies || canSeries) list.push('analysis');
    if (canWatchStats) list.push('watching');
    return list;
  }, [showLibrary, canGaps, canJellyfin, canProwlarr, canTorrents, canWatchStats, canMovies, canSeries]);

  const [tab, setTab] = useRouteViewState<InsightsTabId>('InsightsPage:tab', 'library');
  // Movies/Episodes scope for the Analysis tab — shared by all three cards so
  // the two aggregate cards dedupe onto one request.
  const [analysisKind, setAnalysisKind] = React.useState<MediaAnalysisKindFilter>('all');
  // Permissions load async — fall back to the first offered tab until the
  // chosen one (or any) is available.
  const activeTab = tabs.includes(tab) ? tab : tabs[0];
  const tabScrollerRef = useActiveTabInView(activeTab);
  const queryClient = useQueryClient();

  return (
    <div className="flex flex-col min-h-0 animate-content-in">
      <PullToRefresh
        onRefresh={() => Promise.all([
          queryClient.invalidateQueries({ queryKey: ['insights'] }),
          queryClient.invalidateQueries({ queryKey: queryKeys.libraryGaps() }),
        ])}
      />
      <PageTitle>Insights</PageTitle>
      <div
        className="page-toolbar page-toolbar-flush [--flush-pb:0.75rem] app-chrome-bar bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/80 flex items-center justify-between gap-3"
      >
        <div className="w-full sm:w-56">
          <DateRangeSelect value={calendarValue} onChange={handleRangeChange} />
        </div>
      </div>

      <div data-scroll-restoration-key="insights-content" className="page-bleed flex-1 pt-3 pb-6 space-y-4">
        {tabs.length > 1 && (
          // Radix Tabs: the same segmented track as the other pages' section
          // switches, plus roving focus + arrow keys. Five tabs only just fit
          // a 320px phone, so larger text scrolls the track (as Cleanup's)
          // rather than clipping the last tab.
          <Tabs
            value={activeTab ?? undefined}
            onValueChange={(v) => setTab(v as (typeof tabs)[number])}
            className="gap-0"
          >
            {/* The scroller is a wrapper with 4px above and below (taken back by
                the negative margin), so it doesn't clip the tabs' 44px hit areas
                to the 36px track as a scrolling list did. It keeps the selected
                tab in view rather than restoring a saved offset. */}
            <div ref={tabScrollerRef} data-scroll-restoration-ignore className="no-scrollbar -my-1 overflow-x-auto overflow-y-hidden py-1">
              <TabsList aria-label="Insight sections" variant="segmented" className="w-max min-w-full sm:min-w-0">
                {tabs.map((id) => (
                  <TabsTrigger key={id} value={id}>
                    {TAB_LABELS[id]}
                  </TabsTrigger>
                ))}
              </TabsList>
            </div>
          </Tabs>
        )}

        {/* Health + KPIs live in the Library tab; when that tab isn't permitted
            (or no tab is), surface them standalone so they're never lost. */}
        {!tabs.includes('library') && (
          <div className="space-y-4">
            <ServiceHealthStrip />
            <KpiRow stats={stats} loading={statsLoading} />
          </div>
        )}
        {activeTab === 'library' && (
          <div className="space-y-4 animate-content-in">
            <ServiceHealthStrip />
            <KpiRow stats={stats} loading={statsLoading} />
            {showLibrary && <LibraryGrowthCard range={range} />}
            {canGaps && <LibraryGapsCard />}
            {canJellyfin && <JellyfinLibrariesCard />}
          </div>
        )}
        {activeTab === 'downloads' && (
          <div className="space-y-4 animate-content-in">
            {showLibrary && <DownloadSuccessCard range={range} />}
            {showLibrary && <DownloadPipelineCard range={range} />}
            {canProwlarr && <TopIndexersCard range={range} />}
          </div>
        )}
        {activeTab === 'storage' && (
          <div className="space-y-4 animate-content-in">
            {showLibrary && <StorageInsightsCard />}
            {canTorrents && <SeedingEconomicsCard />}
          </div>
        )}
        {activeTab === 'analysis' && (
          <div className="space-y-4 animate-content-in">
            <TechnicalBreakdownCard kind={analysisKind} onKindChange={setAnalysisKind} canMovies={canMovies} canSeries={canSeries} />
            <QualityScoreCard kind={analysisKind} />
            <FileExplorerCard kind={analysisKind} />
          </div>
        )}
        {activeTab === 'watching' && (
          <div className="space-y-4 animate-content-in">
            <WatchStatsSection range={range} />
          </div>
        )}
      </div>
    </div>
  );
}
