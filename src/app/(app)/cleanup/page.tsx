'use client';

import { useRouteViewState } from '@/lib/hooks/use-route-view-state';

import { useCallback, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { PullToRefresh } from '@/components/ui/pull-to-refresh';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { CleanupDashboardTab } from './_components/cleanup-dashboard-tab';
import { QueueCleanerTab } from './_components/queue-cleaner-tab';
import { DownloadCleanerTab } from './_components/download-cleaner-tab';
import { CleanupHistoryTab } from './_components/cleanup-history-tab';
import { LibraryCleanupTab } from './_components/library-cleanup-tab';
import { useCan, useMe } from '@/components/permission-provider';
import { PageTitle } from '@/components/layout/page-title';
import { useLeaveConfirm, useUnsavedChangesGuard } from '@/lib/hooks/use-unsaved-changes-guard';
import { useActiveTabInView } from '@/lib/hooks/use-active-tab-in-view';

export default function CleanupPage() {
  const [tab, setTab] = useRouteViewState<'dashboard' | 'queue' | 'download' | 'library' | 'history'>('CleanupPage:tab', 'dashboard');
  const [dirty, setDirty] = useState<{ queue: boolean; download: boolean; library: boolean }>({ queue: false, download: false, library: false });
  const canManage = useCan('cleanup.manage');
  // Library cleanup deletes whole titles: its rules and Delete now are admin-only (the API enforces it).
  const isAdmin = useMe()?.role === 'admin';
  const activeTab = (!canManage && (tab === 'queue' || tab === 'download')) || (!isAdmin && tab === 'library') ? 'dashboard' : tab;
  const tabScrollerRef = useActiveTabInView(activeTab);
  const queryClient = useQueryClient();
  // A refetch can re-seed the cleaner forms, so a pull over unsaved edits asks first.
  // A tab with unsaved edits stays mounted while another is open (see below), so
  // any of them counts, as long as the person may still open it.
  const editingUnsaved = (canManage && (dirty.queue || dirty.download)) || (isAdmin && dirty.library);
  useUnsavedChangesGuard(editingUnsaved);
  const leave = useLeaveConfirm(editingUnsaved, '/dashboard');
  const [confirmRefresh, setConfirmRefresh] = useState(false);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['cleanup'] });

  // Stable callbacks so the child tabs don't see a new prop identity on every
  // parent render. Without useCallback, the child useEffect that depends on
  // onDirtyChange re-fires every render → re-sets parent state → infinite loop.
  const onQueueDirty = useCallback((d: boolean) => {
    setDirty((prev) => (prev.queue === d ? prev : { ...prev, queue: d }));
  }, []);
  const onDownloadDirty = useCallback((d: boolean) => {
    setDirty((prev) => (prev.download === d ? prev : { ...prev, download: d }));
  }, []);
  const onLibraryDirty = useCallback((d: boolean) => {
    setDirty((prev) => (prev.library === d ? prev : { ...prev, library: d }));
  }, []);

  return (
    <div className="pb-6 max-w-screen-2xl mx-auto animate-content-in">
      <PullToRefresh onRefresh={() => (editingUnsaved ? setConfirmRefresh(true) : refresh())} />
      <ConfirmDialog
        open={confirmRefresh}
        onOpenChange={setConfirmRefresh}
        title="Refresh with unsaved changes?"
        description="Refreshing can replace your unsaved cleaner changes with the saved settings."
        confirmLabel="Refresh"
        onConfirm={() => {
          setConfirmRefresh(false);
          void refresh();
        }}
      />
      <ConfirmDialog
        {...leave.dialog}
        title="Discard unsaved changes?"
        description="Your cleaner changes haven't been saved. Leaving now will discard them."
        confirmLabel="Discard changes"
        cancelLabel="Keep editing"
        destructive
      />
      <PageTitle>Cleanup</PageTitle>
      <Tabs value={activeTab} onValueChange={(v) => setTab(v as typeof tab)}>
        <div
          className="page-toolbar page-toolbar-flush mb-4 app-chrome-bar bg-background/95 [--flush-pb:0.5rem] backdrop-blur supports-[backdrop-filter]:bg-background/80"
        >
          {/* The scroller wraps the track with 4px above and below, so it doesn't
              clip the tabs' 44px hit areas to the 36px track, and keeps the
              selected tab in view (as Insights). */}
          <div ref={tabScrollerRef} data-scroll-restoration-ignore className="no-scrollbar -my-1 overflow-x-auto overflow-y-hidden py-1">
          <TabsList variant="segmented" className="w-max min-w-full sm:min-w-0">
          <TabsTrigger value="dashboard">Dashboard</TabsTrigger>
          {canManage && (
            <TabsTrigger value="queue">
              Queue
              {dirty.queue && (
                <span
                  aria-label="Unsaved changes"
                  className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-amber-500"
                />
              )}
            </TabsTrigger>
          )}
          {canManage && (
            <TabsTrigger value="download">
              Download
              {dirty.download && (
                <span
                  aria-label="Unsaved changes"
                  className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-amber-500"
                />
              )}
            </TabsTrigger>
          )}
          {isAdmin && (
            <TabsTrigger value="library">
              Library
              {dirty.library && (
                <span
                  aria-label="Unsaved changes"
                  className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-amber-500"
                />
              )}
            </TabsTrigger>
          )}
          <TabsTrigger value="history">History</TabsTrigger>
          </TabsList>
          </div>
        </div>

        <TabsContent value="dashboard" className="readable-column-wide">
          <CleanupDashboardTab onNavigate={(target) => setTab(target)} />
        </TabsContent>
        {/* Radix takes a tab away when another opens, and its unsaved edits went
            with it. One that has any stays, hidden, until they are saved or discarded. */}
        {canManage && (
          <TabsContent value="queue" forceMount={dirty.queue || undefined} className="readable-column-wide data-[state=inactive]:hidden">
            <QueueCleanerTab active={activeTab === 'queue'} onDirtyChange={onQueueDirty} />
          </TabsContent>
        )}
        {canManage && (
          <TabsContent value="download" forceMount={dirty.download || undefined} className="readable-column-wide data-[state=inactive]:hidden">
            <DownloadCleanerTab active={activeTab === 'download'} onDirtyChange={onDownloadDirty} />
          </TabsContent>
        )}
        {isAdmin && (
          <TabsContent value="library" forceMount={dirty.library || undefined} className="readable-column-wide data-[state=inactive]:hidden">
            <LibraryCleanupTab onDirtyChange={onLibraryDirty} />
          </TabsContent>
        )}
        <TabsContent value="history" className="readable-column-wide">
          <CleanupHistoryTab />
        </TabsContent>
      </Tabs>
    </div>
  );
}
