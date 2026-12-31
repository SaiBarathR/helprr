'use client';

import { cn } from '@/lib/utils';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from '@/components/ui/app-link';
import { useAppRouter as useRouter } from '@/components/layout/navigation-provider';
import { endOfDay, format, subDays } from 'date-fns';
import { formatDate } from '@/lib/date-format';
import type { DateRange } from 'react-day-picker';
import { PageTitle } from '@/components/layout/page-title';
import { Button } from '@/components/ui/button';
import { SearchInput } from '@/components/media/search-input';
import { useIsMobile } from '@/hooks/use-is-mobile';
import {
  ActiveFilterBar,
  FilterDot,
  filterButtonLabel,
  searchFilter,
  type ActiveFilter,
} from '@/components/ui/active-filter-bar';
import { PageSpinner } from '@/components/ui/page-spinner';
import { ErrorState } from '@/components/ui/error-state';
import { Calendar } from '@/components/ui/calendar';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Separator } from '@/components/ui/separator';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  Drawer,
  DrawerContent,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from '@/components/ui/drawer';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Bell,
  Check,
  X,
  Settings2,
  Loader2,
  Trash2,
  Info,
  ExternalLink,
  Search,
  SlidersHorizontal,
  Layers,
  Calendar as CalendarIcon,
  CalendarClock,
} from 'lucide-react';
import { formatDistanceToNow } from 'date-fns';
import { create } from 'zustand';
import { toast } from 'sonner';
import { useRestorableInfiniteQuery as useInfiniteQuery } from '@/lib/hooks/use-restorable-infinite-query';
import { keepPreviousData, useQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { ApiError, jsonFetcher } from '@/lib/query-fetch';
import { fetchOrOffline, isQueryOffline } from '@/lib/network-error';
import { isFinalClientError } from '@/lib/query-client';
import { useUIStore } from '@/lib/store';
import { EVENT_GROUPS, EVENT_META, type NotificationEventType } from '@/lib/notification-events';
import { EventIcon, getEventColorClass } from '@/components/notifications/event-visuals';
import { SwipeRow } from '@/components/ui/swipe-row';
import { QuickContextMenu } from '@/components/ui/quick-context-menu';
import { PullToRefresh } from '@/components/ui/pull-to-refresh';
import { NotificationDetailDrawer, type GroupedNotificationItem } from '@/components/notifications/notification-detail-drawer';
import { ADMIN_ONLY_EVENT_TYPES, EVENT_TYPE_TO_CAPABILITY } from '@/lib/capabilities';
import { getMediaHrefFromIds } from '@/lib/media-href';
import { useMe, hasCapability } from '@/components/permission-provider';
import { useBadgeActions } from '@/components/layout/badge-provider';
import type { HistoryItem, QueueItem } from '@/types';

type NotificationSource = 'sonarr' | 'radarr' | 'lidarr' | 'qbittorrent' | 'jellyfin';

interface NotificationMetadata {
  source?: NotificationSource;
  id?: number;
  movieId?: number;
  seriesId?: number;
  seasonNumber?: number;
  episodeId?: number;
  instanceId?: string;
  redirect?: string;
  hash?: string;
  sessionId?: string;
  sentCount?: number;
  grouped?: boolean;
  groupCount?: number;
  items?: GroupedNotificationItem[];
}

interface Notification {
  id: string;
  eventType: string;
  title: string;
  body: string;
  metadata?: NotificationMetadata | null;
  read: boolean;
  createdAt: string;
}

// `removed`: rows of this list dropped on screen since its last page was fetched.
type NotificationsPage = { records: Notification[]; totalRecords: number; removed?: number };

const PAGE_SIZE = 30;
const LISTS_KEY = ['notifications', 'list'] as const;

// Rows deleted on screen, from the swipe on: the undo toast may still be up, or
// a list fetched before the DELETE still on its way. Kept outside the page and
// the list cache, so neither a refetch nor leaving and returning shows them again.
const useDeletedIds = create<{ ids: ReadonlySet<string> }>(() => ({ ids: new Set() }));

function setDeletedOnScreen(id: string, deleted: boolean) {
  useDeletedIds.setState(({ ids }) => {
    const next = new Set(ids);
    if (deleted) next.add(id);
    else next.delete(id);
    return { ids: next };
  });
}

// Apply an updater to every record across all loaded pages of the infinite list.
function mapNotifications(
  data: InfiniteData<NotificationsPage> | undefined,
  fn: (n: Notification) => Notification,
): InfiniteData<NotificationsPage> | undefined {
  if (!data) return data;
  return { ...data, pages: data.pages.map((pg) => ({ ...pg, records: pg.records.map(fn) })) };
}

// Drop a record from every loaded page and decrement the (per-page) totalRecords.
// Used when a row no longer matches the active filter (e.g. marked read under the
// unread view) so it doesn't linger until the next refetch.
function removeNotification(
  data: InfiniteData<NotificationsPage> | undefined,
  id: string,
): InfiniteData<NotificationsPage> | undefined {
  if (!data) return data;
  if (!data.pages.some((pg) => pg.records.some((n) => n.id === id))) return data;
  return {
    ...data,
    pages: data.pages.map((pg, i) => ({
      ...pg,
      records: pg.records.filter((n) => n.id !== id),
      totalRecords: Math.max(0, (pg.totalRecords ?? 0) - 1),
      // The server's later rows moved up by one; getNextPageParam steps back for it.
      ...(i === data.pages.length - 1 ? { removed: (pg.removed ?? 0) + 1 } : {}),
    })),
  };
}

function toNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number.parseInt(value, 10);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function toIsoDate(value: Date): string {
  return format(value, 'yyyy-MM-dd');
}

function parseIsoDate(value: string | null): Date | undefined {
  if (!value) return undefined;
  const d = new Date(`${value}T00:00:00`);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

// The picked days are this device's days, so the server gets their exact
// start and end: a bare date would be read in UTC and in the server's zone.
function setDateParams(params: URLSearchParams, dateFrom: string | null, dateTo: string | null) {
  const from = parseIsoDate(dateFrom);
  const to = parseIsoDate(dateTo);
  if (from) params.set('dateFrom', from.toISOString());
  if (to) params.set('dateTo', endOfDay(to).toISOString());
}

const QUICK_RANGES = [
  { label: '7d', days: 7 },
  { label: '30d', days: 30 },
  { label: '3m', days: 90 },
];

type DeleteMode = 'all' | 'filtered';

export default function NotificationsPage() {
  const me = useMe();
  const router = useRouter();
  const { adjustBadge, setBadge, refreshBadges } = useBadgeActions();

  const filters = useUIStore((s) => s.notificationsFilters);
  const setSearch = useUIStore((s) => s.setNotificationsSearch);
  const setEventTypes = useUIStore((s) => s.setNotificationsEventTypes);
  const setReadState = useUIStore((s) => s.setNotificationsReadState);
  const setDateRange = useUIStore((s) => s.setNotificationsDateRange);
  const resetFilters = useUIStore((s) => s.resetNotificationsFilters);
  const hasHydrated = useUIStore((s) => s.hasHydrated);

  const queryClient = useQueryClient();
  const [searchInput, setSearchInput] = useState(filters.search);
  const narrow = useIsMobile(639);
  const [debouncedSearch, setDebouncedSearch] = useState(filters.search);
  const [markingAll, setMarkingAll] = useState(false);
  const [filterDrawerOpen, setFilterDrawerOpen] = useState(false);
  const [detailNotification, setDetailNotification] = useState<Notification | null>(null);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [calendarOpen, setCalendarOpen] = useState(false);

  const queueItemsByKeyRef = useRef<Map<string, QueueItem & { source?: string }>>(new Map());
  const queueCacheLoadedRef = useRef(false);
  const historyItemsByKeyRef = useRef<Map<string, HistoryItem>>(new Map());
  const historyCacheLoadedBySourceRef = useRef<Set<'sonarr' | 'radarr'>>(new Set());
  const resolvedHrefByNotificationRef = useRef<Map<string, string>>(new Map());
  const resolvingHrefPromisesRef = useRef<Map<string, Promise<string>>>(new Map());

  // Sync local search input with persisted store on hydration
  useEffect(() => {
    if (hasHydrated) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- restore the search draft and debounced query from the hydrated filter store
      setSearchInput(filters.search);
      setDebouncedSearch(filters.search);
    }
  }, [hasHydrated, filters.search]);

  // Debounce search input → persisted store
  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(searchInput);
      setSearch(searchInput);
    }, 300);
    return () => clearTimeout(t);
  }, [searchInput, setSearch]);

  const buildParams = useCallback((p: number) => {
    const params = new URLSearchParams({ page: String(p), pageSize: String(PAGE_SIZE) });
    const q = debouncedSearch.trim();
    if (q) params.set('q', q);
    if (filters.eventTypes.length) params.set('eventType', filters.eventTypes.join(','));
    if (filters.readState !== 'all') {
      params.set('read', filters.readState === 'read' ? 'true' : 'false');
    }
    setDateParams(params, filters.dateFrom, filters.dateTo);
    return params;
  }, [debouncedSearch, filters.eventTypes, filters.readState, filters.dateFrom, filters.dateTo]);

  // The list query key carries the active filters; changing a filter swaps the
  // key and useInfiniteQuery refetches automatically (replaces the manual effect).
  const listKey = useMemo(
    () =>
      [
        ...LISTS_KEY,
        {
          q: debouncedSearch.trim(),
          eventTypes: filters.eventTypes,
          readState: filters.readState,
          dateFrom: filters.dateFrom,
          dateTo: filters.dateTo,
        },
      ] as const,
    [debouncedSearch, filters.eventTypes, filters.readState, filters.dateFrom, filters.dateTo],
  );

  const notificationsQuery = useInfiniteQuery({
    queryKey: listKey,
    queryFn: async ({ pageParam, signal }) => {
      const res = await fetchOrOffline(`/api/notifications?${buildParams(pageParam).toString()}`, { signal });
      if (!res.ok) throw new ApiError(res.status, `GET /api/notifications → ${res.status}`);
      return (await res.json()) as NotificationsPage;
    },
    initialPageParam: 1,
    // Rows deleted (or read, under Unread) since the last page shift the rest up,
    // so ask again for the page the first unseen row is on now.
    getNextPageParam: (lastPage, _allPages, lastPageParam) => {
      const seen = Math.max(0, lastPageParam * PAGE_SIZE - (lastPage.removed ?? 0));
      return seen < (lastPage.totalRecords ?? 0) ? Math.floor(seen / PAGE_SIZE) + 1 : undefined;
    },
    enabled: hasHydrated,
    // Keep the current list on screen while a filter/search change refetches,
    // so the page never blanks to a full-screen spinner.
    placeholderData: keepPreviousData,
  });
  const deletedIds = useDeletedIds((s) => s.ids);
  const notifications = useMemo(() => {
    // New arrivals and re-asked pages repeat rows across pages: show each once.
    const byId = new Map<string, Notification>();
    for (const n of notificationsQuery.data?.pages.flatMap((pg) => pg.records ?? []) ?? []) {
      if (!byId.has(n.id) && !deletedIds.has(n.id)) byId.set(n.id, n);
    }
    return [...byId.values()].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  }, [notificationsQuery.data, deletedIds]);
  const total = notificationsQuery.data?.pages[0]?.totalRecords ?? 0;
  // Every loaded row was read (under Unread) or deleted, but the server has more.
  const { hasNextPage, isFetching, isError, fetchNextPage } = notificationsQuery;
  const refilling = notifications.length === 0 && hasNextPage && !isError;
  useEffect(() => {
    if (refilling && !isFetching) void fetchNextPage();
  }, [refilling, isFetching, fetchNextPage]);
  const loading = !hasHydrated || notificationsQuery.isLoading || refilling;
  // Offline, a first load pauses instead of failing, so it has no error; either
  // way an unloaded list must not claim there are no notifications.
  const offline = isQueryOffline(notificationsQuery);
  const loadFailed = notifications.length === 0 && (offline || notificationsQuery.isError);

  // Event types present in the user's history — so anything they can see is
  // filterable, even without the matching notify.* receive capability.
  const { data: eventTypesData } = useQuery({
    queryKey: ['notifications', 'event-types'],
    queryFn: jsonFetcher<{ eventTypes?: string[] }>('/api/notifications/event-types'),
    staleTime: 5 * 60_000,
  });
  const availableEventTypes = useMemo(
    () => new Set<string>(Array.isArray(eventTypesData?.eventTypes) ? eventTypesData.eventTypes : []),
    [eventTypesData],
  );

  // The lists under other filters were cached before this change, so they would
  // come back with the old rows. Only while this page shows its own list: once
  // it has unmounted, that list is inactive too.
  const dropOtherLists = useCallback(() => {
    queryClient.removeQueries({ queryKey: LISTS_KEY, type: 'inactive' });
  }, [queryClient]);

  // Callers only invoke this for an unread item, so the nav badge drops by 1.
  const markAsRead = useCallback(async (id: string) => {
    // A list on its way was read before this change and would undo it: stop it,
    // and load again once the server has the change.
    const interrupted = queryClient.isFetching({ queryKey: listKey }) > 0;
    if (interrupted) await queryClient.cancelQueries({ queryKey: listKey });
    const before = queryClient.getQueryData<InfiniteData<NotificationsPage>>(listKey);
    const after = queryClient.setQueryData<InfiniteData<NotificationsPage>>(listKey, (old) =>
      // Under the unread view the row no longer matches the filter — drop it
      // rather than leaving a now-read row visible until the next refetch.
      filters.readState === 'unread'
        ? removeNotification(old, id)
        : mapNotifications(old, (n) => (n.id === id ? { ...n, read: true } : n)),
    );
    adjustBadge('notifications', -1, -1);
    dropOtherLists();
    try {
      const res = await fetch(`/api/notifications/${id}`, { method: 'PUT' });
      if (!res.ok) throw new Error();
      if (interrupted) void queryClient.invalidateQueries({ queryKey: listKey });
    } catch {
      toast.error('Could not mark it as read');
      adjustBadge('notifications', 1, 1);
      // Offline there is no reload to correct the row, so put it back here.
      if (queryClient.getQueryData(listKey) === after) queryClient.setQueryData(listKey, before);
      void queryClient.invalidateQueries({ queryKey: listKey });
    }
  }, [adjustBadge, queryClient, listKey, filters.readState, dropOtherLists]);

  // Swipe-delete is recoverable: the row is hidden at once and the DELETE
  // (permanent — there is no un-delete API) is only sent once the undo toast
  // settles, or right away when the app is closed or put in the background.
  const deleteOne = useCallback((n: Notification) => {
    setDeletedOnScreen(n.id, true);
    if (!n.read) adjustBadge('notifications', -1, -1);
    let settled = false;
    const settle = () => {
      if (settled) return false;
      settled = true;
      window.removeEventListener('pagehide', onHide);
      document.removeEventListener('visibilitychange', onVisibility);
      return true;
    };
    const restore = () => {
      setDeletedOnScreen(n.id, false);
      if (!n.read) adjustBadge('notifications', 1, 1);
    };
    const commit = async (keepalive = false) => {
      if (!settle()) return;
      try {
        const res = await fetch(`/api/notifications/${n.id}`, { method: 'DELETE', keepalive });
        // 404: already gone, which is what was asked for.
        if (!res.ok && res.status !== 404) throw new Error();
        // A list on its way would overwrite this and lose count of the moved-up rows: load it again.
        if (queryClient.isFetching({ queryKey: LISTS_KEY }) > 0) {
          void queryClient.invalidateQueries({ queryKey: LISTS_KEY });
        } else {
          queryClient.setQueriesData<InfiniteData<NotificationsPage>>({ queryKey: LISTS_KEY }, (old) =>
            removeNotification(old, n.id),
          );
        }
      } catch {
        toast.error('Failed to delete notification');
        restore();
        // The delete may have gone through with only its answer lost: ask what is there.
        void queryClient.invalidateQueries({ queryKey: LISTS_KEY });
        void refreshBadges();
      }
    };
    const toastId = toast('Notification deleted', {
      action: {
        label: 'Undo',
        onClick: () => {
          if (settle()) restore();
        },
      },
      onAutoClose: () => void commit(),
      onDismiss: () => void commit(),
    });
    // pagehide for unloads; visibilitychange for an iOS app that is swiped away
    // or backgrounded, which may never get a pagehide.
    function onHide() {
      void commit(true);
      toast.dismiss(toastId);
    }
    function onVisibility() {
      if (document.visibilityState === 'hidden') onHide();
    }
    window.addEventListener('pagehide', onHide);
    document.addEventListener('visibilitychange', onVisibility);
  }, [adjustBadge, queryClient, refreshBadges]);

  const resolveQueueNotificationHref = useCallback(async (source: 'sonarr' | 'radarr', id: number) => {
    const cacheKey = `${source}:${id}`;
    const cachedQueueItem = queueItemsByKeyRef.current.get(cacheKey);
    if (cachedQueueItem) {
      return getMediaHrefFromIds({
        movieId: cachedQueueItem.movieId,
        seriesId: cachedQueueItem.seriesId,
        seasonNumber: cachedQueueItem.seasonNumber ?? cachedQueueItem.episode?.seasonNumber,
        episodeId: cachedQueueItem.episodeId ?? cachedQueueItem.episode?.id,
        instanceId: cachedQueueItem.instanceId,
      });
    }
    if (queueCacheLoadedRef.current) return null;

    try {
      const res = await fetch('/api/activity/queue');
      if (!res.ok) return null;
      const data = await res.json();
      for (const record of (data.records || []) as (QueueItem & { source?: string })[]) {
        if (record.source === 'sonarr' || record.source === 'radarr') {
          queueItemsByKeyRef.current.set(`${record.source}:${record.id}`, record);
        }
      }
      queueCacheLoadedRef.current = true;

      const queueItem = queueItemsByKeyRef.current.get(cacheKey);
      if (!queueItem) return null;
      return getMediaHrefFromIds({
        movieId: queueItem.movieId,
        seriesId: queueItem.seriesId,
        seasonNumber: queueItem.seasonNumber ?? queueItem.episode?.seasonNumber,
        episodeId: queueItem.episodeId ?? queueItem.episode?.id,
        instanceId: queueItem.instanceId,
      });
    } catch {
      return null;
    }
  }, []);

  const resolveHistoryNotificationHref = useCallback(async (source: 'sonarr' | 'radarr', id: number) => {
    const cacheKey = `${source}:${id}`;
    const cachedHistoryItem = historyItemsByKeyRef.current.get(cacheKey);
    if (cachedHistoryItem) {
      return getMediaHrefFromIds({
        movieId: cachedHistoryItem.movieId,
        seriesId: cachedHistoryItem.seriesId,
        seasonNumber: cachedHistoryItem.episode?.seasonNumber,
        episodeId: cachedHistoryItem.episodeId ?? cachedHistoryItem.episode?.id,
        instanceId: cachedHistoryItem.instanceId,
      });
    }
    if (historyCacheLoadedBySourceRef.current.has(source)) return null;

    try {
      const params = new URLSearchParams({
        source,
        eventType: 'imported',
        page: '1',
        pageSize: '500',
      });
      const res = await fetch(`/api/activity/history?${params.toString()}`);
      if (!res.ok) return null;
      const data = await res.json();
      for (const record of (data.records || []) as HistoryItem[]) {
        historyItemsByKeyRef.current.set(`${source}:${record.id}`, record);
      }
      historyCacheLoadedBySourceRef.current.add(source);

      const historyItem = historyItemsByKeyRef.current.get(cacheKey);
      if (!historyItem) return null;
      return getMediaHrefFromIds({
        movieId: historyItem.movieId,
        seriesId: historyItem.seriesId,
        seasonNumber: historyItem.episode?.seasonNumber,
        episodeId: historyItem.episodeId ?? historyItem.episode?.id,
        instanceId: historyItem.instanceId,
      });
    } catch {
      return null;
    }
  }, []);

  const resolveNotificationHref = useCallback(async (notification: Notification) => {
    const cachedHref = resolvedHrefByNotificationRef.current.get(notification.id);
    if (cachedHref) return cachedHref;

    const inFlightHrefPromise = resolvingHrefPromisesRef.current.get(notification.id);
    if (inFlightHrefPromise) return inFlightHrefPromise;

    const resolveHrefPromise = (async () => {
      const metadata = notification.metadata;
      if (typeof metadata?.redirect === 'string' && metadata.redirect.length > 0) {
        return metadata.redirect;
      }

      const directMediaHref = getMediaHrefFromIds({
        movieId: metadata?.movieId,
        seriesId: metadata?.seriesId,
        seasonNumber: metadata?.seasonNumber,
        episodeId: metadata?.episodeId,
        instanceId: metadata?.instanceId,
      });
      if (directMediaHref) {
        return directMediaHref;
      }

      const source = metadata?.source;
      const metadataId = toNumber(metadata?.id);
      if ((source === 'sonarr' || source === 'radarr') && metadataId) {
        if (notification.eventType === 'imported' || notification.eventType === 'upgraded') {
          const historyHref = await resolveHistoryNotificationHref(source, metadataId);
          if (historyHref) return historyHref;
        }

        const queueHref = await resolveQueueNotificationHref(source, metadataId);
        if (queueHref) return queueHref;

        return `/activity?tab=queue&source=${source}`;
      }

      if (source === 'qbittorrent') return '/torrents';
      if (source === 'jellyfin') return '/jellyfin';

      if (notification.eventType === 'healthWarning' || notification.eventType === 'healthRestored') return '/settings/status';
      if (notification.eventType === 'upcomingPremiere') return '/calendar';
      if (
        notification.eventType === 'grabbed'
        || notification.eventType === 'downloadFailed'
        || notification.eventType === 'importFailed'
      ) {
        return '/activity?tab=queue';
      }
      if (notification.eventType === 'imported' || notification.eventType === 'upgraded') return '/activity/history';
      if (
        notification.eventType === 'torrentAdded'
        || notification.eventType === 'torrentCompleted'
        || notification.eventType === 'torrentDeleted'
      ) {
        return '/torrents';
      }
      return '/activity';
    })();

    resolvingHrefPromisesRef.current.set(notification.id, resolveHrefPromise);

    try {
      const resolvedHref = await resolveHrefPromise;
      resolvedHrefByNotificationRef.current.set(notification.id, resolvedHref);
      return resolvedHref;
    } finally {
      resolvingHrefPromisesRef.current.delete(notification.id);
    }
  }, [resolveHistoryNotificationHref, resolveQueueNotificationHref]);

  const handleNotificationClick = useCallback(async (notification: Notification) => {
    if (!notification.read) void markAsRead(notification.id);
    const href = await resolveNotificationHref(notification);
    router.push(href);
  }, [markAsRead, resolveNotificationHref, router]);

  const handleOpenDetail = useCallback((notification: Notification) => {
    if (!notification.read) {
      void markAsRead(notification.id);
      setDetailNotification({ ...notification, read: true });
    } else {
      setDetailNotification(notification);
    }
  }, [markAsRead]);

  async function markAllRead() {
    setMarkingAll(true);
    try {
      const res = await fetch('/api/notifications/read-all', { method: 'POST' });
      if (!res.ok) throw new Error('Failed');
      if (filters.readState === 'unread') {
        // Everything just became read — the unread list is now empty; reset it.
        await queryClient.resetQueries({ queryKey: listKey });
      } else {
        queryClient.setQueryData<InfiniteData<NotificationsPage>>(listKey, (old) =>
          mapNotifications(old, (n) => ({ ...n, read: true })),
        );
      }
      dropOtherLists();
      setBadge('notifications', { total: 0, attention: 0 });
      toast.success('All marked as read');
    } catch { toast.error('Failed'); }
    finally { setMarkingAll(false); }
  }

  // Filter helpers
  const toggleEventType = useCallback((type: string) => {
    const next = filters.eventTypes.includes(type)
      ? filters.eventTypes.filter((t) => t !== type)
      : [...filters.eventTypes, type];
    setEventTypes(next);
  }, [filters.eventTypes, setEventTypes]);

  const dateRangeForCalendar: DateRange | undefined = useMemo(() => {
    const from = parseIsoDate(filters.dateFrom);
    const to = parseIsoDate(filters.dateTo);
    if (!from && !to) return undefined;
    return { from, to };
  }, [filters.dateFrom, filters.dateTo]);

  const applyQuickRange = useCallback((days: number) => {
    const to = new Date();
    const from = subDays(to, days - 1);
    setDateRange(toIsoDate(from), toIsoDate(to));
  }, [setDateRange]);

  const dateRangeLabel = useMemo(() => {
    if (!filters.dateFrom && !filters.dateTo) return 'Any time';
    const fromStr = filters.dateFrom ? formatDate(parseIsoDate(filters.dateFrom)!) : '…';
    const toStr = filters.dateTo ? formatDate(parseIsoDate(filters.dateTo)!) : 'now';
    return fromStr === toStr ? fromStr : `${fromStr} → ${toStr}`;
  }, [filters.dateFrom, filters.dateTo]);

  const hasActiveFilters =
    debouncedSearch.trim().length > 0
    || filters.eventTypes.length > 0
    || filters.readState !== 'all'
    || filters.dateFrom !== null
    || filters.dateTo !== null;

  // The filter drawer's choices, plus the search, as chips.
  const drawerFilters: ActiveFilter[] = [
    ...filters.eventTypes.map((type) => ({
      id: `event:${type}`,
      label: EVENT_META[type as NotificationEventType]?.label ?? type,
      onRemove: () => toggleEventType(type),
    })),
    ...(filters.readState !== 'all'
      ? [{ id: 'read', label: filters.readState === 'unread' ? 'Unread' : 'Read', onRemove: () => setReadState('all') }]
      : []),
    ...(filters.dateFrom || filters.dateTo
      ? [{ id: 'date', label: dateRangeLabel, onRemove: () => setDateRange(null, null) }]
      : []),
  ];
  const activeFilters = [...drawerFilters, ...searchFilter(searchInput, () => setSearchInput(''))];

  // Bulk delete
  const [deleteMode, setDeleteMode] = useState<DeleteMode>('all');

  async function performDelete() {
    setDeleting(true);
    try {
      let url = '/api/notifications';
      if (deleteMode === 'all') {
        url += '?all=true';
      } else {
        const params = new URLSearchParams();
        const q = debouncedSearch.trim();
        if (q) params.set('q', q);
        if (filters.eventTypes.length) params.set('eventType', filters.eventTypes.join(','));
        if (filters.readState !== 'all') {
          params.set('read', filters.readState === 'read' ? 'true' : 'false');
        }
        setDateParams(params, filters.dateFrom, filters.dateTo);
        if ([...params.keys()].length === 0) params.set('all', 'true');
        url += `?${params.toString()}`;
      }
      const res = await fetch(url, { method: 'DELETE' });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || 'Delete failed');
      }
      const data = await res.json();
      toast.success(`Deleted ${data.deletedCount} notification${data.deletedCount === 1 ? '' : 's'}`);
      setDeleteDialogOpen(false);
      // Reset the infinite list back to a fresh first page.
      await queryClient.resetQueries({ queryKey: listKey });
      dropOtherLists();
      // A delete can remove an unknown number of unread rows; the badge endpoint
      // counts unread live from the DB, so refetch the authoritative number.
      refreshBadges();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Delete failed');
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="space-y-3 animate-content-in">
      {/* New rows can arrive from polling at any time; the badge endpoint counts
          unread live, so refresh both together. */}
      <PullToRefresh
        onRefresh={() => Promise.all([notificationsQuery.refetch(), refreshBadges()])}
      />
      <PageTitle>Notifications</PageTitle>
      <div className="page-toolbar page-toolbar-flush [--flush-pb:0.5rem] app-chrome-bar bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/80">
        {/* Search and the actions share one row, as on Movies and Discover. */}
        <div className="flex items-center gap-1">
          <div className="relative min-w-0 flex-1">
            <Search className="h-4 w-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
            <SearchInput
              value={searchInput}
              onChange={setSearchInput}
              historyKey="notifications"
              // The row holds four actions, so phones get the short form.
              placeholder={narrow ? 'Search…' : 'Search notifications…'}
              aria-label="Search notifications"
              // Room for the clear button only once there is text: at 320 px,
              // beside four 44 px actions, the empty field read "Searc".
              className={cn('pl-9 h-10', searchInput.length > 0 ? 'pr-9' : 'pr-3')}
            />
            {searchInput.length > 0 && (
              <button
                type="button"
                onClick={() => setSearchInput('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-muted-foreground hover:text-foreground"
                aria-label="Clear search"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
          {hasCapability(me, 'scheduledAlerts.view') && (
            <Link
              href="/notifications/scheduled"
              className="min-w-[44px] min-h-[44px] flex items-center justify-center text-primary"
              aria-label="Scheduled alerts"
            >
              <CalendarClock className="h-5 w-5" />
            </Link>
          )}
          <button
            type="button"
            onClick={() => setFilterDrawerOpen(true)}
            className="min-w-[44px] min-h-[44px] flex items-center justify-center text-primary relative"
            aria-label={filterButtonLabel('Filter notifications', drawerFilters.length > 0)}
          >
            <SlidersHorizontal className="h-5 w-5" />
            <FilterDot active={drawerFilters.length > 0} />
          </button>
          <Link
            href="/settings/notifications"
            className="min-w-[44px] min-h-[44px] flex items-center justify-center text-primary"
            aria-label="Notification preferences"
          >
            <Settings2 className="h-5 w-5" />
          </Link>
          <button
            onClick={markAllRead}
            disabled={markingAll}
            className="min-w-[44px] min-h-[44px] flex items-center justify-center text-primary"
            aria-label="Mark all as read"
          >
            {markingAll ? <Loader2 className="h-5 w-5 animate-spin" /> : <Check className="h-5 w-5" />}
          </button>
        </div>
      </div>

      <ActiveFilterBar
        filters={activeFilters}
        onClearAll={() => { resetFilters(); setSearchInput(''); }}
      />

      {loading ? (
        <PageSpinner />
      ) : loadFailed ? (
        <ErrorState
          message={offline ? "You're offline" : "Couldn't load notifications"}
          onRetry={isFinalClientError(notificationsQuery.error) ? undefined : () => void notificationsQuery.refetch()}
          retrying={notificationsQuery.isFetching}
        />
      ) : notifications.length === 0 ? (
        <div className="text-center py-12 text-muted-foreground">
          <Bell className="h-8 w-8 mx-auto mb-2 opacity-50" />
          <p>{hasActiveFilters ? 'No notifications match your filters' : 'No notifications yet'}</p>
        </div>
      ) : (
        <>
          <div className="space-y-0.5 animate-list-in">
            {notifications.map((n) => (
              <SwipeRow
                key={n.id}
                leftAction={!n.read ? {
                  label: 'Read',
                  icon: <Check className="h-4 w-4" />,
                  className: 'bg-primary text-primary-foreground',
                  onAction: () => void markAsRead(n.id),
                } : undefined}
                rightAction={{
                  label: 'Delete',
                  icon: <Trash2 className="h-4 w-4" />,
                  className: 'bg-destructive text-destructive-foreground',
                  onAction: () => void deleteOne(n),
                }}
              >
                <QuickContextMenu
                  label={`Actions for ${n.title}`}
                  groups={[
                    {
                      id: 'navigation',
                      actions: [
                        {
                          id: 'go-to-item',
                          label: 'Go to item',
                          icon: <ExternalLink className="h-4 w-4" />,
                          onSelect: () => void handleNotificationClick(n),
                        },
                        {
                          id: 'view-details',
                          label: 'View details',
                          icon: <Info className="h-4 w-4" />,
                          onSelect: () => handleOpenDetail(n),
                        },
                        ...(!n.read
                          ? [{
                              id: 'mark-read',
                              label: 'Mark as read',
                              icon: <Check className="h-4 w-4" />,
                              onSelect: () => void markAsRead(n.id),
                            }]
                          : []),
                      ],
                    },
                    {
                      id: 'destructive',
                      actions: [{
                        id: 'delete',
                        label: 'Delete',
                        icon: <Trash2 className="h-4 w-4" />,
                        destructive: true,
                        onSelect: () => deleteOne(n),
                      }],
                    },
                  ]}
                >
                  <div
                    className={`group relative w-full text-left flex items-start gap-3 py-3 cursor-pointer transition-colors active:bg-muted/50 ${!n.read ? 'border-l-2 border-l-primary bg-primary/5' : ''
                      }`}
                  >
                    <div className={`p-1.5 rounded-lg mt-0.5 ${getEventColorClass(n.eventType)}`}>
                      <EventIcon type={n.eventType} className="h-4 w-4" />
                    </div>
                    {/* Stretched over the row. Its own button, not the row, since a
                        screen reader can't reach a button inside a button. */}
                    <button
                      type="button"
                      data-context-menu-row
                      onClick={() => void handleNotificationClick(n)}
                      className="block flex-1 min-w-0 cursor-pointer text-left after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset"
                    >
                      {!n.read && <span className="sr-only">Unread. </span>}
                      <span className={`block text-sm ${!n.read ? 'font-semibold' : ''} truncate`}>
                        {n.metadata?.grouped && (
                          <Layers className="inline-block h-3 w-3 mr-1 -mt-0.5 text-muted-foreground" aria-label="Grouped" />
                        )}
                        {n.title}
                      </span>{' '}
                      <span className="block text-xs text-muted-foreground truncate">{n.body}</span>
                    </button>
                    <span className="text-[11px] text-muted-foreground shrink-0">
                      {formatDistanceToNow(new Date(n.createdAt), { addSuffix: true })}
                    </span>
                    <button
                      type="button"
                      aria-label={`View details of ${n.title}`}
                      onClick={() => handleOpenDetail(n)}
                      // 28px drawn, with a 44px tap area (touch-target). The row clips at
                      // its edge, so the area grows leftward from the button's right edge.
                      className="relative z-10 touch-target after:left-auto after:right-0 after:[transform:translateY(-50%)] shrink-0 p-1.5 rounded-md text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
                    >
                      <Info className="h-4 w-4" />
                    </button>
                  </div>
                </QuickContextMenu>
              </SwipeRow>
            ))}
          </div>
          {notificationsQuery.hasNextPage && (
            <Button
              variant="ghost"
              className="w-full"
              onClick={() => notificationsQuery.fetchNextPage()}
              disabled={notificationsQuery.isFetchingNextPage}
            >
              {notificationsQuery.isFetchingNextPage ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-label="Loading" />
              ) : (
                'Load more'
              )}
            </Button>
          )}
        </>
      )}

      {/* Detail drawer */}
      <NotificationDetailDrawer
        notification={detailNotification}
        onClose={() => setDetailNotification(null)}
        canGoTo
        onGoTo={detailNotification
          ? () => {
              const n = detailNotification;
              setDetailNotification(null);
              void handleNotificationClick(n);
            }
          : undefined}
        onNavigateItem={(href) => {
          setDetailNotification(null);
          router.push(href);
        }}
      />

      {/* Filter drawer */}
      <Drawer open={filterDrawerOpen} onOpenChange={setFilterDrawerOpen}>
        <DrawerContent>
          <DrawerHeader>
            <DrawerTitle>Filter notifications</DrawerTitle>
          </DrawerHeader>
          <div className="px-4 pb-2 space-y-5 overflow-y-auto flex-1 min-h-0">
            {/* Event types */}
            <div className="space-y-3">
              <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Event types</p>
              {EVENT_GROUPS.map((group) => {
                const visibleTypes = group.types.filter((t) =>
                  (hasCapability(me, EVENT_TYPE_TO_CAPABILITY[t]) || availableEventTypes.has(t))
                  && (!ADMIN_ONLY_EVENT_TYPES.has(t) || me?.role === 'admin')
                );
                if (visibleTypes.length === 0) return null;
                return (
                <div key={group.id} className="space-y-1.5">
                  <p className="text-[11px] font-medium text-muted-foreground">{group.title}</p>
                  <div className="flex flex-wrap gap-1.5">
                    {visibleTypes.map((type) => {
                      const selected = filters.eventTypes.includes(type);
                      return (
                        <button
                          aria-pressed={selected}
                          key={type}
                          type="button"
                          onClick={() => toggleEventType(type)}
                          className={`px-2.5 py-1.5 rounded-full text-xs font-medium border transition-colors min-h-[32px] ${selected
                            ? 'bg-primary text-primary-foreground border-primary'
                            : 'bg-muted/40 text-foreground border-transparent hover:bg-muted'
                            }`}
                        >
                          {EVENT_META[type].label}
                        </button>
                      );
                    })}
                  </div>
                </div>
                );
              })}
            </div>

            <Separator />

            {/* Read state */}
            <div className="space-y-2">
              <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Read state</p>
              {/* Radix Tabs: segmented look + roving focus / arrow-key nav. */}
              <Tabs
                value={filters.readState}
                onValueChange={(v) => setReadState(v as 'all' | 'unread' | 'read')}
                className="gap-0"
              >
                <TabsList className="grid w-full grid-cols-3 h-auto gap-1 p-1 rounded-md bg-muted/40" aria-label="Read state">
                  {(['all', 'unread', 'read'] as const).map((opt) => (
                    <TabsTrigger
                      key={opt}
                      value={opt}
                      className="py-2 rounded text-xs font-medium capitalize data-[state=active]:shadow-sm"
                    >
                      {opt}
                    </TabsTrigger>
                  ))}
                </TabsList>
              </Tabs>
            </div>

            <Separator />

            {/* Date range */}
            <div className="space-y-2">
              <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Date range</p>
              <div className="flex flex-wrap gap-1.5">
                {QUICK_RANGES.map((r) => (
                  <button
                    key={r.label}
                    type="button"
                    onClick={() => applyQuickRange(r.days)}
                    className="px-2.5 py-1 rounded-md text-xs font-medium bg-muted/50 text-muted-foreground hover:text-foreground transition-colors"
                  >
                    {r.label}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => setDateRange(null, null)}
                  className="px-2.5 py-1 rounded-md text-xs font-medium bg-muted/50 text-muted-foreground hover:text-foreground transition-colors"
                >
                  All time
                </button>
              </div>
              <Popover open={calendarOpen} onOpenChange={setCalendarOpen}>
                <PopoverTrigger asChild>
                  <Button variant="outline" className="w-full justify-start text-left text-xs h-9 font-normal">
                    <CalendarIcon className="mr-2 h-3.5 w-3.5 text-muted-foreground" />
                    {dateRangeLabel}
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-auto p-0" align="start">
                  <Calendar
                    mode="range"
                    selected={dateRangeForCalendar}
                    onSelect={(range) => {
                      setDateRange(
                        range?.from ? toIsoDate(range.from) : null,
                        range?.to ? toIsoDate(range.to) : null,
                      );
                      if (range?.to) setCalendarOpen(false);
                    }}
                    disabled={{ after: new Date() }}
                    numberOfMonths={1}
                  />
                </PopoverContent>
              </Popover>
            </div>
          </div>
          <DrawerFooter className="flex-row gap-2">
            <Button
              variant="outline"
              className="h-11"
              onClick={() => {
                setFilterDrawerOpen(false);
                setDeleteMode(hasActiveFilters ? 'filtered' : 'all');
                setDeleteDialogOpen(true);
              }}
            >
              <Trash2 className="mr-2 h-4 w-4" />
              Delete…
            </Button>
            <div className="flex-1" />
            <Button
              variant="ghost"
              className="h-11"
              onClick={() => { resetFilters(); setSearchInput(''); }}
            >
              Reset
            </Button>
            <Button className="h-11" onClick={() => setFilterDrawerOpen(false)}>
              Done
            </Button>
          </DrawerFooter>
        </DrawerContent>
      </Drawer>

      {/* Bulk delete confirmation */}
      <Dialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete notification history</DialogTitle>
            <DialogDescription className="sr-only">
              Choose whether to delete all notifications or only the filtered ones.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <label className="flex items-start gap-3 p-3 rounded-md border cursor-pointer hover:bg-muted/30">
              <input
                type="radio"
                name="delete-mode"
                checked={deleteMode === 'all'}
                onChange={() => setDeleteMode('all')}
                className="mt-1"
              />
              <div className="flex-1">
                <p className="text-sm font-medium">All notifications</p>
                <p className="text-xs text-muted-foreground">Permanently delete every notification.</p>
              </div>
            </label>

            <label className={`flex items-start gap-3 p-3 rounded-md border cursor-pointer hover:bg-muted/30 ${!hasActiveFilters ? 'opacity-50 cursor-not-allowed' : ''}`}>
              <input
                type="radio"
                name="delete-mode"
                checked={deleteMode === 'filtered'}
                onChange={() => setDeleteMode('filtered')}
                disabled={!hasActiveFilters}
                className="mt-1"
              />
              <div className="flex-1">
                <p className="text-sm font-medium">Notifications matching current filters</p>
                <p className="text-xs text-muted-foreground">
                  {hasActiveFilters
                    ? `Will delete the ${total} notification${total === 1 ? '' : 's'} currently matched. Use the date-range filter to delete by date.`
                    : 'Set filters first (event type, date range, etc.) to delete a subset.'}
                </p>
              </div>
            </label>
          </div>
          <DialogFooter className="gap-2">
            <Button
              variant="outline"
              className="h-11"
              onClick={() => setDeleteDialogOpen(false)}
              disabled={deleting}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              className="h-11"
              onClick={performDelete}
              disabled={deleting || (deleteMode === 'filtered' && !hasActiveFilters)}
            >
              {deleting ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Trash2 className="mr-2 h-4 w-4" />}
              Delete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
