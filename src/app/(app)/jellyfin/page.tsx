'use client';

import { useRouteViewState } from '@/lib/hooks/use-route-view-state';
import { useMemo } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { PullToRefresh } from '@/components/ui/pull-to-refresh';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useCan } from '@/components/permission-provider';
import { HistoryTab } from './_components/history-tab';
import { OverviewTab } from './_components/overview-tab';
import { StatsTab } from './_components/stats-tab';
import { UsersTab } from './_components/users-tab';
import { PageTitle } from '@/components/layout/page-title';

// ─── Types ───

type TabKey = 'overview' | 'users' | 'history' | 'stats';

const TABS: { key: TabKey; label: string }[] = [
  { key: 'overview', label: 'Overview' },
  { key: 'users', label: 'Users' },
  { key: 'history', label: 'History' },
  { key: 'stats', label: 'Stats' },
];

// ─── Main Page ───

export default function JellyfinPage() {
  const pageQueryClient = useQueryClient();
  const [tab, setTab] = useRouteViewState<TabKey>('JellyfinPage:tab', 'overview');
  // A tab is shown only to someone its routes answer: Users reads the sessions
  // and the playback analytics, History and Stats the analytics alone.
  const canSessions = useCan('jellyfin.sessions');
  const canStats = useCan('jellyfin.stats');
  const visibleTabs = useMemo(
    () =>
      TABS.filter((t) => {
        if (t.key === 'users') return canSessions && canStats;
        if (t.key === 'history' || t.key === 'stats') return canStats;
        return true;
      }),
    [canSessions, canStats]
  );
  // One tab is nothing to choose from: Overview is then shown without tab markup.
  const hasTabs = visibleTabs.length > 1;

  return (
    <div className="flex flex-col min-h-0 animate-content-in">
      <PullToRefresh onRefresh={() => pageQueryClient.invalidateQueries({ queryKey: ['jellyfin'] })} />
      {/* Radix Tabs: same segmented look, plus roving focus + arrow-key nav. */}
      <Tabs
        value={visibleTabs.some((item) => item.key === tab) ? tab : 'overview'}
        onValueChange={(v) => setTab(v as TabKey)}
        className="flex flex-1 min-h-0 flex-col gap-0"
      >
        <PageTitle>Jellyfin</PageTitle>
        {hasTabs && (
          <div className="page-toolbar page-toolbar-flush [--flush-pb:0.75rem] app-chrome-bar bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/80">
            <TabsList aria-label="Jellyfin sections" variant="segmented">
              {visibleTabs.map((t) => (
                <TabsTrigger key={t.key} value={t.key}>
                  {t.label}
                </TabsTrigger>
              ))}
            </TabsList>
          </div>
        )}

        <div className="page-bleed flex-1 pt-3 pb-4">
          {hasTabs ? <TabsContent value="overview"><OverviewTab /></TabsContent> : <OverviewTab />}
          {canSessions && canStats && <TabsContent value="users"><UsersTab /></TabsContent>}
          {canStats && <TabsContent value="history"><HistoryTab /></TabsContent>}
          {canStats && <TabsContent value="stats"><StatsTab /></TabsContent>}
        </div>
      </Tabs>
    </div>
  );
}
