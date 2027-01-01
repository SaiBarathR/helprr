'use client';

import { isFreshArrival, readRouteScrollState, routeScrollKey, setFreshArrival } from '@/lib/route-scroll-state';
import { useRouteViewState } from '@/lib/hooks/use-route-view-state';

import {
  createContext,
  forwardRef,
  useCallback,
  useContext,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactElement,
} from 'react';
import Link from '@/components/ui/app-link';
import { useWindowVirtualizer } from '@tanstack/react-virtual';
import {
  startOfMonth,
  endOfMonth,
  startOfWeek,
  endOfWeek,
  addMonths,
  addWeeks,
  format,
  eachDayOfInterval,
  isToday,
  isSameMonth,
  startOfDay,
} from 'date-fns';
import {
  ChevronLeft,
  ChevronRight,
  Tv,
  Film,
  Disc3,
  Bell,
  Eye,
  EyeOff,
  Image as ImageIcon,
  ImageOff,
  CalendarPlus,
  MoreHorizontal,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { PageSpinner } from '@/components/ui/page-spinner';
import { PullToRefresh } from '@/components/ui/pull-to-refresh';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  ResponsiveMenu,
  ResponsiveMenuActionItem,
  ResponsiveMenuCheckboxItem,
  ResponsiveMenuSeparator,
} from '@/components/ui/responsive-menu';
import {
  FinaleBadge,
  ReleaseTypeBadge,
  getMonthBorderClass,
} from '@/components/calendar/release-badges';
import { MissingInstancesNote } from '@/components/missing-instances-note';
import { useCalendar } from '@/hooks/use-calendar';
import { useIsMobile } from '@/hooks/use-is-mobile';
import { useUIStore } from '@/lib/store';
import { InstanceFilter, severalInstanceLabels, withAppName, type InstanceOption } from '@/components/instance-filter';
import { useQuery } from '@tanstack/react-query';
import { jsonFetcher } from '@/lib/query-fetch';
import { queryKeys } from '@/lib/query-keys';
import { scrollBehavior } from '@/lib/reduced-motion';
import { ActiveFilterBar, FilterDot, filterButtonLabel } from '@/components/ui/active-filter-bar';
import { ScheduledAlertButton } from '@/components/scheduled-alerts/scheduled-alert-dialog';
import { QuickContextMenu } from '@/components/ui/quick-context-menu';
import type { ScheduledAlertDraft } from '@/lib/scheduled-alerts/types';
import type { CalendarEvent } from '@/types';
import { FadeInImage } from '@/components/media/fade-in-image';
import { HeroImage } from '@/components/media/hero-image';
import { isProtectedApiImageSrc, toCachedImageSrc, type ImageServiceHint } from '@/lib/image';
import { PageTitle } from '@/components/layout/page-title';
import { formatDate, formatTime } from '@/lib/date-format';
import { calendarEventDate, calendarEventDayKey, compareCalendarEvents, isAllDayEvent } from '@/lib/release-day';
import { CalendarFeedDialog } from '@/components/calendar/calendar-feed-dialog';
import { useVisibleArr } from '@/components/use-visible-arr';
import { CALENDAR_EVENT_SOURCE } from '@/lib/arr-visibility';
import { useCalendarMonitoredDefault } from '@/lib/hooks/use-calendar-monitored-default';

/** The app behind each event type, to tell same-named instances apart. */
const NO_EVENTS: CalendarEvent[] = [];
const EVENT_APP = { episode: 'sonarr', movie: 'radarr', album: 'lidarr' } as const;

/** Detail-page link for a calendar event, by media type. Carries the owning
 * instance so a non-default-instance item opens the correct instance. */

/**
 * Radarr and Lidarr give a release day as an instant (often UTC midnight), not
 * a time: "5:30 AM" in India was that midnight. All day, as the calendar feed has it.
 */
function eventTimeLabel(event: CalendarEvent, date: Date): string {
  // A scheduled alert sits on its release day when it has one (all day too),
  // else at the time it notifies.
  return isAllDayEvent(event) ? 'All day' : formatTime(date);
}
function eventHref(event: CalendarEvent): string {
  if (event.href) return event.href;
  const q = event.instanceId ? `?instance=${event.instanceId}` : '';
  if (event.type === 'episode' && event.seriesId != null) return `/series/${event.seriesId}${q}`;
  if (event.type === 'album' && event.albumId != null) return `/music/album/${event.albumId}${q}`;
  if (event.movieId != null) return `/movies/${event.movieId}${q}`;
  return '/notifications/scheduled';
}

/** The event's own poster URL, as an alert stores it (not proxied). An album
 *  has no poster: Lidarr gives it a square cover. */
function posterFromEvent(event: CalendarEvent): string | null {
  const img = event.images?.find((i) => i.coverType === 'poster') ?? event.images?.find((i) => i.coverType === 'cover');
  return img?.remoteUrl ?? img?.url ?? null;
}

// Calendar artwork goes through the image proxy, like every other poster in
// the app: an *arr's own image URLs may be unreachable from the browser, and the
// proxy caches and resizes them. Scheduled alerts carry TMDB or AniList art.
function imageHint(event: CalendarEvent): ImageServiceHint | undefined {
  if (event.origin === 'scheduled') return undefined;
  return CALENDAR_EVENT_SOURCE[event.type];
}

/** A small poster for display: 160px covers the widest calendar poster at 3x. */
function posterSrc(event: CalendarEvent): string | null {
  return toCachedImageSrc(posterFromEvent(event), imageHint(event), { width: 160 });
}

/** Wide artwork for the mobile row backdrop (fanart, falling back to banner
 *  or album cover). Distinct from the poster so the crop suits a short row. */
function backdropFromEvent(event: CalendarEvent): string | null {
  const images = event.images ?? [];
  const img =
    images.find((i) => i.coverType === 'fanart') ??
    images.find((i) => i.coverType === 'banner') ??
    images.find((i) => i.coverType === 'cover');
  return toCachedImageSrc(img?.remoteUrl ?? img?.url ?? null, imageHint(event), { width: 640 });
}

/** Artwork layer behind an event row: dimmed backdrop fading toward the text
 *  side so the row copy stays readable. Sits under content — the content
 *  siblings must be `relative` to paint above it. */
function RowBackdrop({ src }: { src: string | null }) {
  const imageOpacity = useUIStore((s) => s.calendarImageOpacity);
  if (!src) return null;
  return (
    <div aria-hidden className="absolute inset-0 pointer-events-none">
      <HeroImage
        src={src}
        alt=""
        fill
        sizes="100vw"
        className="object-cover"
        style={{ opacity: imageOpacity / 100 }}
        unoptimized={isProtectedApiImageSrc(src)}
      />
      <div className="absolute inset-0 bg-gradient-to-r from-background via-background/80 to-background/40" />
    </div>
  );
}

// The page's calendar refetch, for the rows' alert buttons: a saved alert
// shows as "Scheduled" on its row at once, not after a reload.
const AlertSavedContext = createContext<(() => void) | undefined>(undefined);

/** Instance names by instanceId, only for apps with more than one instance:
 *  "show all" lists the same episode once per Sonarr, and without the name the
 *  rows looked like duplicates. */
const InstanceLabelsContext = createContext<ReadonlyMap<string, string>>(new Map());

function InstanceChip({ event }: { event: CalendarEvent }) {
  const labels = useContext(InstanceLabelsContext);
  const label = event.instanceId ? labels.get(event.instanceId) : undefined;
  if (!label) return null;
  return (
    <Badge variant="outline" className="h-4 min-w-0 max-w-[45%] px-1 py-0 text-[9px]" title={label}>
      <span className="truncate">{label}</span>
    </Badge>
  );
}

function scheduleDraftFromEvent(event: CalendarEvent): ScheduledAlertDraft | null {
  const q = event.instanceId ? `?instance=${event.instanceId}` : '';
  if (event.type === 'episode' && event.seriesId) {
    return {
      source: 'SONARR',
      externalId: String(event.seriesId),
      mediaType: 'series',
      title: event.title,
      subtitle: event.subtitle,
      posterUrl: posterFromEvent(event),
      instanceId: event.instanceId ?? null,
      href: `/series/${event.seriesId}${q}`,
      releaseDate: event.date,
    };
  }
  if (event.type === 'movie' && event.movieId) {
    return {
      source: 'RADARR',
      externalId: String(event.movieId),
      mediaType: 'movie',
      title: event.title,
      subtitle: event.subtitle,
      posterUrl: posterFromEvent(event),
      instanceId: event.instanceId ?? null,
      href: `/movies/${event.movieId}${q}`,
      releaseDate: event.date,
    };
  }
  return null;
}

function CalendarEventContext({
  event,
  children,
  onOpenChange,
}: {
  event: CalendarEvent;
  children: ReactElement;
  onOpenChange?: (open: boolean) => void;
}) {
  const href = eventHref(event);
  const scheduled = event.origin === 'scheduled' || Boolean(event.scheduleLabel);

  return (
    <>
      <QuickContextMenu
        label={`${event.title} calendar actions`}
        actions={[
          {
            id: 'open',
            label: 'Open details',
            icon: <Eye />,
            href,
          },
          ...(scheduled ? [{
            id: 'scheduled',
            label: 'Manage scheduled alerts',
            icon: <Bell />,
            href: '/notifications/scheduled',
          }] : []),
        ]}
        onOpenChange={onOpenChange}
      >
        {children}
      </QuickContextMenu>
    </>
  );
}

/**
 * Render a compact set of filter controls used by the calendar header.
 *
 * @param typeFilter - Currently selected content type: `'all'`, `'episode'`, or `'movie'`.
 * @param setTypeFilter - Callback invoked with a new content type when the user selects a type button.
 * @param monitoredOnly - When true, the UI shows only monitored items.
 * @param setMonitoredOnly - Callback invoked with the new monitored-only state when the user toggles the monitored control.
 * @returns The compact filter bar element containing type buttons and a monitored toggle.
 */

function CompactFilters({
  typeFilter,
  setTypeFilter,
  monitoredOnly,
  setMonitoredOnly,
  showScheduled,
  setShowScheduled,
  showImages,
  setShowImages,
  onSubscribe,
}: {
  typeFilter: 'all' | 'episode' | 'movie' | 'album';
  setTypeFilter: (v: 'all' | 'episode' | 'movie' | 'album') => void;
  monitoredOnly: boolean;
  setMonitoredOnly: (v: boolean) => void;
  showScheduled: boolean;
  setShowScheduled: (v: boolean) => void;
  showImages: boolean;
  setShowImages: (v: boolean) => void;
  onSubscribe: () => void;
}) {
  // The server leaves out the apps whose library the viewer may not see.
  const visibleArr = useVisibleArr();
  const typeOptions = ([
    { value: 'all', label: 'All types', icon: null },
    { value: 'episode', label: 'Episodes', icon: Tv },
    { value: 'movie', label: 'Movies', icon: Film },
    { value: 'album', label: 'Music', icon: Disc3 },
  ] as const).filter((option) => option.value === 'all' || visibleArr.has(CALENDAR_EVENT_SOURCE[option.value]));
  const currentType = typeOptions.find((o) => o.value === typeFilter) ?? typeOptions[0];
  const CurrentTypeIcon = currentType.icon;
  // The ⋯ menu hides these toggles' state below xl, so it carries a dot when they hide events.
  const optionsFiltering = monitoredOnly || !showScheduled;
  // Remember which layout opened the menu, so turning a phone sideways (sheet
  // to dropdown, at 768px) closes it instead of reopening it as a stray dropdown.
  const isPhone = useIsMobile(767);
  const [optionsOpenIn, setOptionsOpenIn] = useState<'sheet' | 'dropdown' | null>(null);
  const layout = isPhone ? 'sheet' : 'dropdown';
  const optionsOpen = optionsOpenIn === layout;
  const setOptionsOpen = (open: boolean) => setOptionsOpenIn(open ? layout : null);

  return (
    // Below lg the visible controls (Type, ⋯) sit far enough apart that each
    // keeps its whole 44px tap area; from lg up they are inline icons.
    <div className="flex items-center gap-2.5 lg:gap-1">
      {/* Type filter — the shared sheet/dropdown menu below lg (like the
          instance filter), inline icon buttons from lg up. */}
      <ResponsiveMenu
        title="Type"
        titleInDropdown
        closeOnPick
        align="end"
        trigger={(
          <Button
            variant="outline"
            size="sm"
            className="relative touch-target lg:hidden h-8 gap-1.5 px-2 sm:px-3"
            title={currentType.label}
            aria-label={`Type: ${currentType.label}`}
          >
            {CurrentTypeIcon ? (
              <CurrentTypeIcon className="h-3.5 w-3.5 shrink-0" />
            ) : (
              <span className="text-[10px] font-bold leading-none">ALL</span>
            )}
            {/* Icon only on phones and in the tablet row, where the width goes to the date. */}
            <span className="hidden sm:inline md:hidden max-w-[8rem] truncate">{currentType.label}</span>
          </Button>
        )}
      >
        {typeOptions.map(({ value, label, icon: Icon }) => (
          <ResponsiveMenuCheckboxItem
            key={value}
            checked={typeFilter === value}
            onCheckedChange={() => setTypeFilter(value)}
          >
            {Icon && <Icon className="h-3.5 w-3.5 mr-1.5" />}
            {label}
          </ResponsiveMenuCheckboxItem>
        ))}
      </ResponsiveMenu>

      <div className="hidden lg:flex items-center gap-1">
        <button
          onClick={() => setTypeFilter('all')}
          className={`relative touch-target p-1.5 pt-0 rounded-md transition-colors ${typeFilter === 'all'
            ? 'bg-muted text-foreground'
            : 'text-muted-foreground hover:text-foreground hover:bg-muted'
            }`}
          title="All"
          aria-label="Show all types"
          aria-pressed={typeFilter === 'all'}
        >
          <span className="text-[10px] font-bold leading-none">ALL</span>
        </button>
        {visibleArr.has('sonarr') && (
          <button
            onClick={() => setTypeFilter('episode')}
            className={`relative touch-target p-1.5 rounded-md transition-colors ${typeFilter === 'episode'
              ? 'bg-[var(--hpr-blue)]/15 text-[var(--hpr-blue)]'
              : 'text-muted-foreground hover:text-foreground hover:bg-muted'
              }`}
            title="Episodes"
            aria-label="Show episodes only"
            aria-pressed={typeFilter === 'episode'}
          >
            <Tv className="h-3.5 w-3.5" />
          </button>
        )}
        {visibleArr.has('radarr') && (
          <button
            onClick={() => setTypeFilter('movie')}
            className={`relative touch-target p-1.5 rounded-md transition-colors ${typeFilter === 'movie'
              ? 'bg-orange-500/15 text-orange-400'
              : 'text-muted-foreground hover:text-foreground hover:bg-muted'
              }`}
            title="Movies"
            aria-label="Show movies only"
            aria-pressed={typeFilter === 'movie'}
          >
            <Film className="h-3.5 w-3.5" />
          </button>
        )}
        {visibleArr.has('lidarr') && (
          <button
            onClick={() => setTypeFilter('album')}
            className={`relative touch-target p-1.5 rounded-md transition-colors ${typeFilter === 'album'
              ? 'bg-emerald-500/15 text-emerald-400'
              : 'text-muted-foreground hover:text-foreground hover:bg-muted'
              }`}
            title="Music"
            aria-label="Show music only"
            aria-pressed={typeFilter === 'album'}
          >
            <Disc3 className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      <div className="w-px h-4 bg-border/50 mx-0.5 max-xl:hidden" />

      {/* Monitored toggle — compact by owner preference: the calendar toolbar
          must fit one line, so these toggles keep their size and get a 44px hit
          area (touch-target) instead of 44px minimums; below xl they live in
          the ⋯ menu. */}
      <button
        onClick={() => setMonitoredOnly(!monitoredOnly)}
        className={`relative touch-target p-1.5 rounded-md transition-colors max-xl:hidden ${monitoredOnly
          ? 'bg-primary/10 text-primary'
          : 'text-muted-foreground hover:text-foreground hover:bg-muted'
          }`}
        title={monitoredOnly ? 'Showing monitored only' : 'Showing all'}
        aria-label="Monitored only"
        aria-pressed={monitoredOnly}
      >
        {monitoredOnly ? (
          <Eye className="h-3.5 w-3.5" />
        ) : (
          <EyeOff className="h-3.5 w-3.5" />
        )}
      </button>

      <div className="w-px h-4 bg-border/50 mx-0.5 max-xl:hidden" />

      <button
        onClick={() => setShowScheduled(!showScheduled)}
        className={`relative touch-target p-1.5 rounded-md transition-colors max-xl:hidden ${showScheduled
          ? 'bg-primary/10 text-primary'
          : 'text-muted-foreground hover:text-foreground hover:bg-muted'
          }`}
        title={showScheduled ? 'Showing scheduled alerts' : 'Hiding scheduled alerts'}
        aria-label="Scheduled alerts"
        aria-pressed={showScheduled}
      >
        <Bell className="h-3.5 w-3.5" />
      </button>

      {/* Poster/backdrop visibility (agenda + week views) */}
      <button
        onClick={() => setShowImages(!showImages)}
        className={`relative touch-target p-1.5 rounded-md transition-colors max-xl:hidden ${showImages
          ? 'bg-muted text-foreground'
          : 'text-muted-foreground hover:text-foreground hover:bg-muted'
          }`}
        title={showImages ? 'Showing artwork' : 'Artwork hidden'}
        aria-label="Show artwork"
        aria-pressed={showImages}
      >
        {showImages ? (
          <ImageIcon className="h-3.5 w-3.5" />
        ) : (
          <ImageOff className="h-3.5 w-3.5" />
        )}
      </button>

      <button
        onClick={onSubscribe}
        className="relative touch-target p-1.5 rounded-md transition-colors text-muted-foreground hover:text-foreground hover:bg-muted max-xl:hidden"
        title="Subscribe in Calendar"
        aria-label="Subscribe in Calendar"
      >
        <CalendarPlus className="h-3.5 w-3.5" />
      </button>

      {/* Below xl the toggles and Subscribe share one ⋯ menu, so phones keep
          the view tabs and filters on one row and tablets and small laptops
          (beside the sidebar) don't wrap; from xl up they stay inline (above). */}
      <ResponsiveMenu
        title="Calendar options"
        align="end"
        open={optionsOpen}
        onOpenChange={setOptionsOpen}
        trigger={(
          <Button
            variant="ghost"
            size="icon"
            className="relative touch-target touch-target-center h-8 w-8 xl:hidden"
            aria-label={filterButtonLabel('Calendar options', optionsFiltering)}
          >
            <MoreHorizontal className="h-4 w-4" />
            <FilterDot active={optionsFiltering} />
          </Button>
        )}
      >
        <ResponsiveMenuCheckboxItem checked={monitoredOnly} onCheckedChange={() => setMonitoredOnly(!monitoredOnly)}>
          Monitored only
        </ResponsiveMenuCheckboxItem>
        <ResponsiveMenuCheckboxItem checked={showScheduled} onCheckedChange={() => setShowScheduled(!showScheduled)}>
          Scheduled alerts
        </ResponsiveMenuCheckboxItem>
        <ResponsiveMenuCheckboxItem checked={showImages} onCheckedChange={() => setShowImages(!showImages)}>
          Show artwork
        </ResponsiveMenuCheckboxItem>
        <ResponsiveMenuSeparator />
        {/* Close the menu (the phone sheet stays open otherwise) before the dialog opens. */}
        <ResponsiveMenuActionItem onSelect={() => { setOptionsOpen(false); onSubscribe(); }}>
          <CalendarPlus className="h-4 w-4" />
          Subscribe in Calendar
        </ResponsiveMenuActionItem>
      </ResponsiveMenu>
    </div>
  );
}

/**
 * Render an agenda-style list of calendar events grouped by day.
 *
 * Groups the provided events by their calendar date and renders each day with a
 * compact date header (weekday, day, month) and a list of event rows. Each row
 * links to the event's detail page (series or movie), shows an icon for type,
 * title, subtitle, time, and a monitored indicator. Events that are not
 * monitored or that have a file are visually muted.
 *
 * @param events - Array of CalendarEvent objects to display; events are grouped by date (`yyyy-MM-dd`) for rendering.
 * @returns A JSX element containing the grouped agenda view.
 */

interface AgendaRow {
  dateKey: string;
  date: Date;
  event: CalendarEvent;
  isFirstOfDay: boolean;
  today: boolean;
}

interface AgendaViewHandle {
  scrollToDate: (dateKey: string) => boolean;
}

const AgendaView = forwardRef<AgendaViewHandle, { events: CalendarEvent[]; showImages: boolean; stickyOffset: number }>(
function AgendaView({ events, showImages, stickyOffset }, ref) {
  'use no memo';

  const rows = useMemo<AgendaRow[]>(() => {
    const groups: Record<string, CalendarEvent[]> = {};
    for (const event of events) {
      const key = calendarEventDayKey(event);
      if (!groups[key]) groups[key] = [];
      groups[key].push(event);
    }
    return Object.entries(groups)
      .sort(([a], [b]) => a.localeCompare(b))
      .flatMap(([dateKey, dayEvents]) => {
        const date = new Date(`${dateKey}T00:00:00`);
        const today = isToday(date);
        return dayEvents.map((event, index) => ({
          dateKey,
          date,
          event,
          isFirstOfDay: index === 0,
          today,
        }));
      });
  }, [events]);

  const [scrollMargin, setScrollMargin] = useState(0);
  const listRef = useRef<HTMLDivElement | null>(null);
  const handleListRef = useCallback((node: HTMLDivElement | null) => {
    listRef.current = node;
    if (node) setScrollMargin(node.getBoundingClientRect().top + window.scrollY);
  }, []);

  useLayoutEffect(() => {
    const node = listRef.current;
    if (!node) return;
    let frameId: number | null = null;
    let lastMargin: number | undefined;
    const measure = () => {
      const margin = node.getBoundingClientRect().top + window.scrollY;
      if (margin === lastMargin) return;
      lastMargin = margin;
      setScrollMargin(margin);
    };
    const scheduleMeasure = () => {
      if (frameId !== null) return;
      frameId = requestAnimationFrame(() => {
        frameId = null;
        measure();
      });
    };
    measure();
    const observer = new ResizeObserver(scheduleMeasure);
    observer.observe(node);
    window.addEventListener('resize', scheduleMeasure);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', scheduleMeasure);
      if (frameId !== null) cancelAnimationFrame(frameId);
    };
  }, [rows.length, showImages]);

  const virtualizer = useWindowVirtualizer({
    count: rows.length,
    estimateSize: () => showImages ? 78 : 62,
    overscan: 5,
    scrollMargin,
    // A day scrolled to (today on open) lands below the sticky toolbar.
    scrollPaddingStart: stickyOffset,
    getItemKey: (index) => {
      const row = rows[index];
      return row
        ? `${row.dateKey}:${row.event.instanceId ?? ''}:${row.event.id}`
        : index;
    },
  });

  useEffect(() => {
    virtualizer.measure();
  }, [virtualizer, rows, showImages]);

  useImperativeHandle(ref, () => ({
    scrollToDate(dateKey: string) {
      const index = rows.findIndex((row) => row.isFirstOfDay && row.dateKey === dateKey);
      if (index < 0) return false;
      virtualizer.scrollToIndex(index, { align: 'start', behavior: 'auto' });
      return true;
    },
  }), [rows, virtualizer]);

  if (rows.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-16 text-muted-foreground">
        <p className="text-sm">No events in this period.</p>
      </div>
    );
  }

  return (
    <div
      ref={handleListRef}
      className="relative w-full"
      style={{ height: virtualizer.getTotalSize() }}
    >
      {virtualizer.getVirtualItems().map((virtualItem) => {
        const row = rows[virtualItem.index];
        return (
          <div
            key={virtualItem.key}
            data-index={virtualItem.index}
            ref={virtualizer.measureElement}
            className="absolute left-0 top-0 w-full"
            style={{
              transform: `translateY(${virtualItem.start - (virtualizer.options.scrollMargin ?? 0)}px)`,
            }}
          >
            <AgendaEventRow row={row} showImages={showImages} />
          </div>
        );
      })}
    </div>
  );
});

AgendaView.displayName = 'AgendaView';

function AgendaEventRow({ row, showImages }: { row: AgendaRow; showImages: boolean }) {
  const { dateKey, date, event, isFirstOfDay, today } = row;
  const href = eventHref(event);
  const eventDate = calendarEventDate(event);
  const scheduleDraft = event.origin !== 'scheduled' ? scheduleDraftFromEvent(event) : null;
  const onAlertSaved = useContext(AlertSavedContext);
  const poster = posterSrc(event);

  return (
    <div
      data-agenda-date={isFirstOfDay ? dateKey : undefined}
      className="relative flex items-start gap-1 overflow-hidden border-b border-border/30"
    >
      {showImages && !event.hasFile && <RowBackdrop src={backdropFromEvent(event)} />}
      <CalendarEventContext event={event}>
        <Link href={href} className="relative flex min-w-0 flex-1 active:bg-muted/30">
          <div className={`flex w-full items-start gap-4 px-1 py-3 ${!event.monitored ? 'opacity-50' : ''}`}>
            <div className="w-10 shrink-0 text-center">
              {isFirstOfDay && (
                <>
                  <p className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                    {format(date, 'EEE')}
                  </p>
                  <p className={`text-2xl font-bold leading-tight ${today ? 'text-primary' : 'text-foreground'}`}>
                    {format(date, 'd')}
                  </p>
                  <p className="text-[10px] uppercase tracking-wide text-muted-foreground">
                    {format(date, 'MMM')}
                  </p>
                </>
              )}
            </div>

            {showImages && (
              <div className="hidden w-9 shrink-0 md:block">
                {poster ? (
                  <div className="relative aspect-[2/3] w-9 overflow-hidden rounded bg-muted/40">
                    <FadeInImage src={poster} alt="" fill sizes="36px" className="object-cover" unoptimized={isProtectedApiImageSrc(poster)} />
                  </div>
                ) : (
                  <div className="aspect-[2/3] w-9 rounded bg-muted/30" />
                )}
              </div>
            )}

            <div className={`min-w-0 flex-1 ${event.hasFile ? 'opacity-60' : ''}`}>
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5">
                  {event.type === 'episode' ? (
                    <Tv className="h-3 w-3 shrink-0 text-[var(--hpr-blue)]" />
                  ) : event.type === 'album' ? (
                    <Disc3 className="h-3 w-3 shrink-0 text-emerald-400" />
                  ) : (
                    <Film className="h-3 w-3 shrink-0 text-orange-400" />
                  )}
                  <p className={`truncate text-sm font-semibold ${event.hasFile ? 'text-muted-foreground line-through' : 'text-foreground'}`}>
                    {event.title}
                  </p>
                </div>
                <span className="ml-2 shrink-0 text-xs tabular-nums text-muted-foreground">
                  {eventTimeLabel(event, eventDate)}
                </span>
              </div>
              <div className="mt-0.5 flex items-center gap-1.5 pl-[18px]">
                {event.releaseType && <ReleaseTypeBadge type={event.releaseType} />}
                {event.finaleType && <FinaleBadge type={event.finaleType} />}
                {(event.origin === 'scheduled' || event.scheduleLabel) && (
                  <Badge variant="secondary" className="h-4 shrink-0 px-1 py-0 text-[9px]">
                    Scheduled
                  </Badge>
                )}
                <InstanceChip event={event} />
                <p className="min-w-0 truncate text-xs text-muted-foreground">{event.subtitle}</p>
              </div>
            </div>

            {event.monitored && (
              <Eye className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground/50" />
            )}
          </div>
        </Link>
      </CalendarEventContext>
      {scheduleDraft && (
        <div className="relative shrink-0 pr-1 pt-3">
          <ScheduledAlertButton draft={scheduleDraft} onSaved={onAlertSaved} />
        </div>
      )}
    </div>
  );
}

/**
 * Month view: a scannable grid plus an always-visible day panel.
 *
 * Every day cell is selectable; the panel under the grid (beside it on xl)
 * lists ALL of the selected day's events as full rows, so overflow is never a
 * dead end — on desktop cells show up to three chips and a "+N more" button
 * that selects the day, on mobile cells show type-colored dots and the panel
 * is the reading surface. Selection anchors to today (or the month's first
 * day with events) whenever the user navigates.
 */

/**
 * A single event chip in the month grid. On pointer hover (desktop) it opens a
 * read-only popover with the event's details — poster, subtitle, air time,
 * release/finale badges, monitored and download state. Tap/click still
 * navigates to the detail page, so touch behavior is unchanged.
 */
function MonthEventItem({ event, showImages }: { event: CalendarEvent; showImages: boolean }) {
  const [open, setOpen] = useState(false);
  const openTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(openTimer.current), []);

  const show = () => {
    window.clearTimeout(openTimer.current);
    openTimer.current = window.setTimeout(() => setOpen(true), 150);
  };
  const hide = () => {
    window.clearTimeout(openTimer.current);
    setOpen(false);
  };

  const href = eventHref(event);
  const accentKey = event.releaseType ?? event.finaleType;
  const accent = getMonthBorderClass(accentKey);
  const eventDate = calendarEventDate(event);
  const poster = posterSrc(event);
  const scheduled = event.origin === 'scheduled' || Boolean(event.scheduleLabel);

  return (
    <Popover open={open} onOpenChange={setOpen} backCloses={false}>
      <CalendarEventContext event={event} onOpenChange={(menuOpen) => { if (menuOpen) hide(); }}>
        <PopoverTrigger asChild>
          <Link
            href={href}
            className="block"
            onMouseEnter={show}
            onMouseLeave={hide}
            onClick={hide}
          >
          <div
            className={`flex items-center gap-1 rounded px-1.5 py-1 text-[10px] leading-tight font-medium truncate transition-opacity hover:opacity-80 ${event.type === 'episode'
              ? 'bg-[var(--hpr-blue)]/15 text-[var(--hpr-blue)]'
              : event.type === 'album'
                ? 'bg-emerald-500/15 text-emerald-400'
                : 'bg-orange-500/15 text-orange-400'
              } ${accent} ${!event.monitored ? 'opacity-50' : ''} ${event.hasFile ? 'line-through decoration-1' : ''
              }`}
          >
            {scheduled ? (
              <Bell className="h-2.5 w-2.5 shrink-0" />
            ) : event.type === 'episode' ? (
              <Tv className="h-2.5 w-2.5 shrink-0" />
            ) : event.type === 'album' ? (
              <Disc3 className="h-2.5 w-2.5 shrink-0" />
            ) : (
              <Film className="h-2.5 w-2.5 shrink-0" />
            )}
            <span className="truncate">{event.title}</span>
          </div>
          </Link>
        </PopoverTrigger>
      </CalendarEventContext>
      <PopoverContent
        side="top"
        align="start"
        sideOffset={6}
        className="w-72 p-3 pointer-events-none"
        onOpenAutoFocus={(e) => e.preventDefault()}
      >
        <div className="flex gap-3">
          {showImages && poster && (
            <div className="relative w-14 shrink-0 self-start overflow-hidden rounded aspect-[2/3] bg-muted">
              <FadeInImage src={poster} alt="" fill sizes="56px" className="object-cover" unoptimized={isProtectedApiImageSrc(poster)} />
            </div>
          )}
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex items-center gap-1.5">
              {event.type === 'episode' ? (
                <Tv className="h-3 w-3 text-[var(--hpr-blue)] shrink-0" />
              ) : event.type === 'album' ? (
                <Disc3 className="h-3 w-3 text-emerald-400 shrink-0" />
              ) : (
                <Film className="h-3 w-3 text-orange-400 shrink-0" />
              )}
              <p className="text-sm font-semibold leading-tight line-clamp-2">{event.title}</p>
            </div>
            {event.subtitle && (
              <p className="text-xs text-muted-foreground line-clamp-2">{event.subtitle}</p>
            )}
            <p className="text-xs text-muted-foreground tabular-nums">
              {formatDate(eventDate, { weekday: 'short', month: 'short', day: 'numeric' })} · {eventTimeLabel(event, eventDate)}
            </p>
            <div className="flex flex-wrap items-center gap-1 pt-0.5">
              {event.releaseType && <ReleaseTypeBadge type={event.releaseType} />}
              {event.finaleType && <FinaleBadge type={event.finaleType} />}
              {scheduled && (
                <Badge variant="secondary" className="text-[9px] px-1 py-0 h-4 shrink-0">
                  {event.scheduleLabel || 'Scheduled'}
                </Badge>
              )}
              {event.instanceLabel && (
                <Badge variant="outline" className="text-[9px] px-1 py-0 h-4 shrink-0">
                  {withAppName(event.instanceLabel, EVENT_APP[event.type])}
                </Badge>
              )}
            </div>
            <div className="flex items-center gap-3 pt-0.5 text-[11px] text-muted-foreground">
              <span className="inline-flex items-center gap-1">
                {event.monitored ? <Eye className="h-3 w-3 text-primary" /> : <EyeOff className="h-3 w-3" />}
                {event.monitored ? 'Monitored' : 'Not monitored'}
              </span>
              <span className={event.hasFile ? 'text-green-500 light:text-green-700' : ''}>
                {event.hasFile ? 'Downloaded' : 'Not downloaded'}
              </span>
            </div>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** Type/origin color for the mobile day-cell dots. */
function dotClass(event: CalendarEvent): string {
  if (event.origin === 'scheduled' || event.scheduleLabel) return 'bg-[var(--hpr-violet)]';
  if (event.type === 'episode') return 'bg-[var(--hpr-blue)]';
  if (event.type === 'album') return 'bg-emerald-400';
  return 'bg-orange-400';
}

/** A full event row inside the day panel: backdrop, poster, badges, time and
 *  the schedule-alert shortcut — the month view's readable surface. */
function DayEventRow({ event, showImages }: { event: CalendarEvent; showImages: boolean }) {
  const href = eventHref(event);
  const eventDate = calendarEventDate(event);
  const scheduleDraft = event.origin !== 'scheduled' ? scheduleDraftFromEvent(event) : null;
  const onAlertSaved = useContext(AlertSavedContext);
  const poster = posterSrc(event);

  return (
    <div className="relative overflow-hidden flex items-center gap-1 border-b border-border/30 last:border-b-0">
      {showImages && !event.hasFile && <RowBackdrop src={backdropFromEvent(event)} />}
      <CalendarEventContext event={event}>
        <Link
          href={href}
          className="relative flex flex-1 min-w-0 transition-colors hover:bg-muted/30 active:bg-muted/50"
        >
        <div
          className={`flex items-center gap-3 py-2.5 px-3 w-full ${!event.monitored ? 'opacity-50' : ''
            }`}
        >
          {showImages && (
            <div className="w-8 shrink-0">
              {poster ? (
                <div className="relative w-8 aspect-[2/3] overflow-hidden rounded bg-muted/40">
                  <FadeInImage src={poster} alt="" fill sizes="32px" className="object-cover" unoptimized={isProtectedApiImageSrc(poster)} />
                </div>
              ) : (
                <div className="w-8 aspect-[2/3] rounded bg-muted/30" />
              )}
            </div>
          )}
          <div className={`flex-1 min-w-0 ${event.hasFile ? 'opacity-60' : ''}`}>
            <div className="flex items-center gap-1.5">
              {event.type === 'episode' ? (
                <Tv className="h-3 w-3 text-[var(--hpr-blue)] shrink-0" />
              ) : event.type === 'album' ? (
                <Disc3 className="h-3 w-3 text-emerald-400 shrink-0" />
              ) : (
                <Film className="h-3 w-3 text-orange-400 shrink-0" />
              )}
              <p
                className={`text-sm font-semibold truncate ${event.hasFile
                  ? 'line-through text-muted-foreground'
                  : 'text-foreground'
                  }`}
              >
                {event.title}
              </p>
            </div>
            <div className="flex items-center gap-1.5 mt-0.5">
              {event.releaseType && <ReleaseTypeBadge type={event.releaseType} />}
              {event.finaleType && <FinaleBadge type={event.finaleType} />}
              {(event.origin === 'scheduled' || event.scheduleLabel) && (
                <Badge variant="secondary" className="text-[9px] px-1 py-0 h-4 shrink-0">
                  {event.scheduleLabel || 'Scheduled'}
                </Badge>
              )}
              <InstanceChip event={event} />
              <p className="text-xs text-muted-foreground truncate min-w-0">
                {event.subtitle}
              </p>
            </div>
          </div>
          <span className="text-xs text-muted-foreground shrink-0 tabular-nums">
            {eventTimeLabel(event, eventDate)}
          </span>
        </div>
        </Link>
      </CalendarEventContext>
      {scheduleDraft && (
        <div className="relative shrink-0 pr-2">
          <ScheduledAlertButton draft={scheduleDraft} onSaved={onAlertSaved} />
        </div>
      )}
    </div>
  );
}

/** The day panel under (beside, on xl) the month grid: date header with a
 *  release count, then every event of the selected day — nothing hidden. */
function DayPanel({
  dateKey,
  events,
  showImages,
}: {
  dateKey: string;
  events: CalendarEvent[];
  showImages: boolean;
}) {
  const date = new Date(dateKey + 'T00:00:00');
  const today = isToday(date);

  return (
    <section
      className={`rounded-xl border overflow-hidden ${today ? 'border-primary/40' : 'border-border/40'
        }`}
    >
      <header className="flex items-baseline gap-2 px-3 py-2.5 border-b border-border/30 bg-muted/30">
        <h2 className="text-sm font-semibold">{format(date, 'EEEE, MMMM d')}</h2>
        {today && (
          <span className="text-[10px] font-medium text-primary uppercase tracking-wide">
            Today
          </span>
        )}
        {events.length > 0 && (
          <span className="ml-auto text-xs text-muted-foreground tabular-nums">
            {events.length} release{events.length === 1 ? '' : 's'}
          </span>
        )}
      </header>
      {events.length === 0 ? (
        <p className="px-3 py-6 text-center text-xs text-muted-foreground">
          No releases this day.
        </p>
      ) : (
        <div>
          {events.map((event) => (
            <DayEventRow key={event.id} event={event} showImages={showImages} />
          ))}
        </div>
      )}
    </section>
  );
}

/** A day picked in the month view, and the currentDate it was picked under. */
type ManualSelection = { anchor: Date; key: string };
const MANUAL_SELECTION = 'manualSelection';

function MonthView({
  currentDate,
  events,
  showImages,
}: {
  currentDate: Date;
  events: CalendarEvent[];
  showImages: boolean;
}) {
  const monthStart = startOfMonth(currentDate);
  const monthEnd = endOfMonth(currentDate);
  const calendarStart = startOfWeek(monthStart, { weekStartsOn: 1 });
  const calendarEnd = endOfWeek(monthEnd, { weekStartsOn: 1 });
  const days = eachDayOfInterval({ start: calendarStart, end: calendarEnd });

  // Events grouped by day in one pass (the grid reads this per cell).
  const eventsByDay = useMemo(() => {
    const map = new Map<string, CalendarEvent[]>();
    for (const event of events) {
      const key = calendarEventDayKey(event);
      const list = map.get(key);
      if (list) list.push(event);
      else map.set(key, [event]);
    }
    return map;
  }, [events]);

  // Manual selection is tied to the currentDate identity it was made under,
  // so any navigation (prev/next/Today swaps the Date object) invalidates it
  // and the selection falls back to the derived default: today when the month
  // contains it, otherwise the month's first day with events.
  const [manualSelection, setManualSelection] = useRouteViewState<ManualSelection | null>(MANUAL_SELECTION, null);
  const panelRef = useRef<HTMLDivElement>(null);

  const defaultKey = useMemo(() => {
    if (isSameMonth(new Date(), currentDate)) return format(new Date(), 'yyyy-MM-dd');
    const monthPrefix = format(currentDate, 'yyyy-MM');
    return (
      Array.from(eventsByDay.keys())
        .filter((key) => key.startsWith(monthPrefix))
        .sort()[0] ?? null
    );
  }, [currentDate, eventsByDay]);

  const selectedKey =
    manualSelection && manualSelection.anchor.getTime() === currentDate.getTime()
      ? manualSelection.key
      : defaultKey;

  function selectDay(key: string) {
    setManualSelection({ anchor: currentDate, key });
    // The panel sits below the grid on small screens; nudge it into view.
    window.requestAnimationFrame(() => {
      panelRef.current?.scrollIntoView({ block: 'nearest', behavior: scrollBehavior() });
    });
  }

  const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const selectedEvents = selectedKey ? eventsByDay.get(selectedKey) ?? [] : [];

  return (
    <div className="xl:grid xl:grid-cols-[minmax(0,1fr)_340px] xl:gap-4 xl:items-start">
      <div>
        <div className="grid grid-cols-7 mb-1">
          {weekdays.map((day) => (
            <div
              key={day}
              className="text-center text-[10px] font-medium text-muted-foreground py-1.5"
            >
              {day}
            </div>
          ))}
        </div>

        <div className="grid grid-cols-7 rounded-lg overflow-hidden border-t border-l border-border/40">
          {days.map((day) => {
            const key = format(day, 'yyyy-MM-dd');
            const dayEvents = eventsByDay.get(key) ?? [];
            const inMonth = isSameMonth(day, currentDate);
            const today = isToday(day);
            const selected = key === selectedKey;
            const overflow = dayEvents.length - 3;

            return (
              <div
                key={key}
                onClick={() => selectDay(key)}
                className={`min-h-[52px] md:min-h-[112px] border-r border-b border-border/40 p-1 md:p-1.5 cursor-pointer transition-colors ${!inMonth ? 'bg-muted/20' : ''
                  } ${today ? 'bg-primary/5' : ''} ${selected
                    ? 'ring-1 ring-inset ring-primary/60 bg-primary/[0.06]'
                    : 'hover:bg-muted/30'
                  }`}
              >
                <div className="flex justify-center md:justify-start">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      selectDay(key);
                    }}
                    aria-pressed={selected}
                    aria-current={today ? 'date' : undefined}
                    className={`text-xs font-medium rounded-full ${today
                      ? 'text-primary font-bold'
                      : inMonth
                        ? 'text-foreground'
                        : 'text-muted-foreground'
                      }`}
                  >
                    <span
                      aria-hidden
                      className={`inline-flex items-center justify-center w-5 h-5 ${today
                        ? 'bg-primary text-primary-foreground rounded-full text-[10px]'
                        : ''
                        }`}
                    >
                      {format(day, 'd')}
                    </span>
                    <span className="sr-only">
                      {format(day, 'MMMM d')}, {dayEvents.length} release
                      {dayEvents.length === 1 ? '' : 's'}
                    </span>
                  </button>
                </div>

                {/* Mobile: type-colored dots — the day panel below is the reading surface. */}
                {dayEvents.length > 0 && (
                  <div className="md:hidden mt-1 flex items-center justify-center gap-[3px]">
                    {dayEvents.slice(0, 4).map((event) => (
                      <span
                        key={event.id}
                        className={`h-1.5 w-1.5 rounded-full ${dotClass(event)} ${!event.monitored ? 'opacity-40' : ''
                          }`}
                      />
                    ))}
                    {dayEvents.length > 4 && (
                      <span className="text-[8px] leading-none text-muted-foreground">+</span>
                    )}
                  </div>
                )}

                {/* Desktop: readable chips; overflow selects the day instead of dead-ending. */}
                <div className="hidden md:block space-y-0.5 mt-0.5">
                  {dayEvents.slice(0, 3).map((event) => (
                    <MonthEventItem key={event.id} event={event} showImages={showImages} />
                  ))}
                  {overflow > 0 && (
                    <button
                      type="button"
                      onClick={() => selectDay(key)}
                      className="w-full text-left px-1.5 py-0.5 text-[10px] font-medium text-primary hover:underline"
                    >
                      +{overflow} more
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <div
        ref={panelRef}
        className="mt-3 xl:mt-0 scroll-mt-[var(--calendar-sticky-offset,6rem)] xl:sticky xl:top-[calc(var(--header-height,0px)+6rem)]"
      >
        {selectedKey ? (
          <DayPanel dateKey={selectedKey} events={selectedEvents} showImages={showImages} />
        ) : (
          <div className="rounded-xl border border-border/40 px-3 py-8 text-center">
            <p className="text-sm text-muted-foreground">
              No releases in {format(currentDate, 'MMMM yyyy')}.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Render a seven-day week view anchored to a given date, listing events grouped by day.
 *
 * @param currentDate - A date within the week to display (week starts on Monday).
 * @param events - Array of CalendarEvent objects to show; events are grouped by their calendar day.
 * @returns The React element representing the week view with one card per day and event rows or a "No events" placeholder.
 */

function WeekView({
  currentDate,
  events,
  showImages,
}: {
  currentDate: Date;
  events: CalendarEvent[];
  showImages: boolean;
}) {
  const weekStart = startOfWeek(currentDate, { weekStartsOn: 1 });
  const weekEnd = endOfWeek(currentDate, { weekStartsOn: 1 });
  const days = eachDayOfInterval({ start: weekStart, end: weekEnd });

  return (
    <div className="space-y-2">
      {days.map((day) => {
        const dayKey = format(day, 'yyyy-MM-dd');
        const dayEvents = events.filter((e) => calendarEventDayKey(e) === dayKey);
        const today = isToday(day);

        return (
          <div
            key={day.toISOString()}
            data-week-date={format(day, 'yyyy-MM-dd')}
            className={`rounded-lg border overflow-hidden transition-colors ${today ? 'border-primary/40 bg-primary/5' : 'border-border/40'
              }`}
          >
            <div className="flex items-center gap-2 px-3 py-2 border-b border-border/30">
              <span
                className={`text-xs font-medium uppercase ${today ? 'text-primary' : 'text-muted-foreground'
                  }`}
              >
                {format(day, 'EEE')}
              </span>
              <span
                className={`text-sm font-semibold ${today ? 'text-primary' : 'text-foreground'
                  }`}
              >
                {format(day, 'd MMM')}
              </span>
              {today && (
                <span className="text-[10px] text-primary/70 font-normal">
                  Today
                </span>
              )}
            </div>
            {dayEvents.length === 0 ? (
              <div className="px-3 py-2">
                <p className="text-xs text-muted-foreground italic">
                  No events
                </p>
              </div>
            ) : (
              <div>
                {dayEvents.map((event) => {
                  const href = eventHref(event);
                  const poster = posterSrc(event);
                  return (
                    <CalendarEventContext key={event.id} event={event}>
                    <Link href={href} className="relative block overflow-hidden">
                      {showImages && !event.hasFile && <RowBackdrop src={backdropFromEvent(event)} />}
                      <div
                        className={`relative flex items-center gap-3 px-3 py-2 transition-colors hover:bg-muted/30 active:bg-muted/50 ${!event.monitored ? 'opacity-50' : ''
                          }`}
                      >
                        {/* Poster (desktop only — mobile relies on the row backdrop) */}
                        {showImages && (
                          <div className="hidden md:block w-7 shrink-0">
                            {poster ? (
                              <div className="relative w-7 aspect-[2/3] overflow-hidden rounded bg-muted/40">
                                <FadeInImage src={poster} alt="" fill sizes="28px" className="object-cover" unoptimized={isProtectedApiImageSrc(poster)} />
                              </div>
                            ) : (
                              <div className="w-7 aspect-[2/3] rounded bg-muted/30" />
                            )}
                          </div>
                        )}
                        {event.type === 'episode' ? (
                          <Tv className="h-3 w-3 text-[var(--hpr-blue)] shrink-0" />
                        ) : event.type === 'album' ? (
                          <Disc3 className="h-3 w-3 text-emerald-400 shrink-0" />
                        ) : (
                          <Film className="h-3 w-3 text-orange-400 shrink-0" />
                        )}
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-1.5">
                            <p
                              className={`text-sm font-medium truncate ${event.hasFile
                                ? 'line-through text-muted-foreground'
                                : ''
                                }`}
                            >
                              {event.title}
                            </p>
                            {event.releaseType && <ReleaseTypeBadge type={event.releaseType} />}
                            {event.finaleType && <FinaleBadge type={event.finaleType} />}
                            {(event.origin === 'scheduled' || event.scheduleLabel) && (
                              <Badge variant="secondary" className="text-[9px] px-1 py-0 h-4 shrink-0">
                                Scheduled
                              </Badge>
                            )}
                            <InstanceChip event={event} />
                          </div>
                          <p className="text-xs text-muted-foreground truncate">
                            {event.subtitle}
                          </p>
                        </div>
                        <span className="text-[10px] text-muted-foreground shrink-0 tabular-nums">
                          {eventTimeLabel(event, calendarEventDate(event))}
                        </span>
                      </div>
                    </Link>
                    </CalendarEventContext>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

// ─── View Tabs (compact pill style) ─────────────────────────────────────────

type ViewType = 'agenda' | 'month' | 'week';

const CALENDAR_VIEWS: { key: ViewType; label: string }[] = [
  { key: 'agenda', label: 'Agenda' },
  { key: 'week', label: 'Week' },
  { key: 'month', label: 'Month' },
];

/**
 * Renders a compact tab control for selecting the calendar view.
 *
 * @param value - The currently selected view (`'agenda' | 'week' | 'month'`).
 * @param onChange - Callback invoked with the newly selected view when a tab is clicked.
 */
function ViewTabs({
  value,
  onChange,
  views,
}: {
  value: ViewType;
  onChange: (v: ViewType) => void;
  views: { key: ViewType; label: string }[];
}) {
  return (
    // Radix Tabs: same segmented look, plus roving focus + arrow-key nav.
    <Tabs value={value} onValueChange={(v) => onChange(v as ViewType)} className="gap-0">
      <TabsList className="flex h-auto bg-muted/60 p-0.5" aria-label="Calendar view">
        {views.map((v) => (
          <TabsTrigger
            key={v.key}
            value={v.key}
            // Narrower on a 320px phone, so the row's last button (⋯) ends inside the screen.
            className="px-2.5 max-[359px]:px-2 py-1 text-[11px] font-medium flex-none data-[state=active]:shadow-sm"
          >
            {v.label}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
}

/**
 * Render the calendar page with controls, navigation, and three view modes: agenda, month, and week.
 *
 * Fetches events for the currently selected date range and type filter, applies an optional monitored-only
 * client-side filter, and displays loading and error states. Provides navigation (back, forward, today)
 * and UI controls for switching views and filters.
 *
 * @returns The rendered calendar page element
 */

export default function CalendarPage() {
  // The server's day can differ from the browser's (time zones), so the server
  // renders no day at all, only what loading.tsx shows.
  const isClient = useSyncExternalStore(subscribeToNothing, () => true, () => false);
  return isClient ? <Calendar /> : <PageSpinner />;
}

const subscribeToNothing = () => () => {};

function Calendar() {
  const calendarView = useUIStore((s) => s.calendarView);
  const setCalendarView = useUIStore((s) => s.setCalendarView);
  const visibleArr = useVisibleArr();
  // A type saved before access to its library was taken away would show nothing.
  const savedTypeFilter = useUIStore((s) => s.calendarTypeFilter);
  const typeFilter = savedTypeFilter !== 'all' && !visibleArr.has(CALENDAR_EVENT_SOURCE[savedTypeFilter]) ? 'all' : savedTypeFilter;
  const setTypeFilter = useUIStore((s) => s.setCalendarTypeFilter);
  // The switch starts at the user's own default (Settings → Appearance →
  // Calendar, saved to their account); flipping it here is for this visit only.
  const { monitoredOnly: monitoredDefault, pending: monitoredDefaultPending } = useCalendarMonitoredDefault();
  const [monitoredChoice, setMonitoredOnly] = useRouteViewState<boolean | null>('monitoredOnly', null);
  const monitoredOnly = monitoredChoice ?? monitoredDefault;
  const instanceFilter = useUIStore((s) => s.calendarInstanceFilter);
  const setInstanceFilter = useUIStore((s) => s.setCalendarInstanceFilter);
  const showScheduled = useUIStore((s) => s.calendarShowScheduled);
  const setShowScheduled = useUIStore((s) => s.setCalendarShowScheduled);
  const showImages = useUIStore((s) => s.calendarShowImages);
  const setShowImages = useUIStore((s) => s.setCalendarShowImages);
  const [subscribeOpen, setSubscribeOpen] = useState(false);

  // Midnight, not the moment of mounting: a tapped day in the month view is
  // anchored to this value, and a remount the same day (Back from a title) must
  // see the same one or the selection is dropped. Prev/next/Today store theirs.
  const [currentDate, setCurrentDate] = useRouteViewState('currentDate', () => startOfDay(new Date()));
  // The period shown and the month view's picked day are kept for Back only.
  // A fresh visit opens on today; reset before paint, so the old view never shows.
  // Read at mount, after the router has put the new URL in place (not during
  // render, when it may still be the previous page's), and taken, so a later
  // Forward to this URL is not mistaken for another fresh visit.
  const freshVisitRef = useRef(false);
  const [, setManualSelection] = useRouteViewState<ManualSelection | null>(MANUAL_SELECTION, null);
  useLayoutEffect(() => {
    freshVisitRef.current = isFreshArrival();
    if (!freshVisitRef.current) return;
    setFreshArrival(null);
    setCurrentDate(startOfDay(new Date()));
    setManualSelection(null);
    setMonitoredOnly(null);
  }, [setCurrentDate, setManualSelection, setMonitoredOnly]);
  const autoFocusPendingRef = useRef(true);
  const autoFocusWaitForLoadRef = useRef(true);
  const autoFocusSawLoadingRef = useRef(false);
  const lastViewRef = useRef<ViewType | null>(null);
  const agendaViewRef = useRef<AgendaViewHandle>(null);

  // Where the sticky toolbar ends once stuck. Days scrolled into view (today on
  // open, a picked day) must land below it; its height changes with the view,
  // the filters and the nav position, so it's measured rather than assumed.
  const toolbarRef = useRef<HTMLDivElement>(null);
  const [stickyOffset, setStickyOffset] = useState(0);
  useEffect(() => {
    const toolbar = toolbarRef.current;
    if (!toolbar) return;
    let frameId: number | null = null;
    let lastOffset = 0;
    const measure = () => {
      const stuckTop = parseFloat(getComputedStyle(toolbar).top) || 0;
      const offset = Math.round(stuckTop + toolbar.offsetHeight) + 8;
      if (offset === lastOffset) return;
      lastOffset = offset;
      setStickyOffset(offset);
    };
    const scheduleMeasure = () => {
      if (frameId !== null) return;
      frameId = requestAnimationFrame(() => {
        frameId = null;
        measure();
      });
    };
    // Measure once now: the jump to today waits for this offset.
    measure();
    const observer = new ResizeObserver(scheduleMeasure);
    observer.observe(toolbar);
    window.addEventListener('resize', scheduleMeasure);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', scheduleMeasure);
      if (frameId !== null) cancelAnimationFrame(frameId);
    };
  }, []);

  useEffect(() => {
    // Back restores where the list was left; a fresh visit opens on today, even
    // though an earlier visit's position is still saved for this URL.
    if (lastViewRef.current === null && !freshVisitRef.current && readRouteScrollState(routeScrollKey(window.location))) {
      autoFocusPendingRef.current = false;
      lastViewRef.current = calendarView;
      return;
    }
    if (lastViewRef.current !== calendarView) {
      if (calendarView === 'agenda' || calendarView === 'week') {
        autoFocusPendingRef.current = true;
        autoFocusWaitForLoadRef.current = true;
        autoFocusSawLoadingRef.current = false;
      }
      lastViewRef.current = calendarView;
    }
  }, [calendarView]);

  // Calculate date range based on view
  const { start, end } = useMemo(() => {
    if (calendarView === 'month') {
      const monthStart = startOfMonth(currentDate);
      const monthEnd = endOfMonth(currentDate);
      return {
        start: startOfWeek(monthStart, { weekStartsOn: 1 }),
        end: endOfWeek(monthEnd, { weekStartsOn: 1 }),
      };
    } else if (calendarView === 'week') {
      return {
        start: startOfWeek(currentDate, { weekStartsOn: 1 }),
        end: endOfWeek(currentDate, { weekStartsOn: 1 }),
      };
    } else {
      return {
        start: startOfMonth(currentDate),
        end: endOfMonth(currentDate),
      };
    }
  }, [calendarView, currentDate]);

  const { events: fetchedEvents, loading: eventsLoading, error, partial, refetch } = useCalendar({
    start,
    end,
    type: typeFilter !== 'all' ? typeFilter : undefined,
    includeScheduled: showScheduled,
  });
  // Held back until the user's default is known, so unmonitored items never
  // flash up for someone whose calendar starts at monitored only.
  const loading = eventsLoading || monitoredDefaultPending;
  const events = monitoredDefaultPending ? NO_EVENTS : fetchedEvents;
  const onAlertSaved = useCallback(() => { void refetch(); }, [refetch]);

  // The configured instances drive the instance filter, not the ones in the
  // loaded range: a week with one instance's events would hide the button and
  // shift the toolbar between views. Same list and cache as Activity's filter.
  const { data: arrConnections } = useQuery({
    queryKey: queryKeys.arrInstances(),
    queryFn: jsonFetcher<Array<{ id: string; label: string; type: string }>>('/api/instances'),
    staleTime: 5 * 60_000,
  });
  const instances = useMemo<InstanceOption[]>(
    () => (Array.isArray(arrConnections) ? arrConnections : [])
      .filter((c) => visibleArr.has(c.type.toLowerCase()))
      .map((c) => ({ id: c.id, label: withAppName(c.label, c.type) })),
    [arrConnections, visibleArr],
  );
  const instanceLabels = useMemo(
    () => severalInstanceLabels(Array.isArray(arrConnections) ? arrConnections : []),
    [arrConnections],
  );

  // Drop a stale instance selection once the list has loaded without it.
  useEffect(() => {
    if (!Array.isArray(arrConnections)) return;
    if (instanceFilter !== 'all' && !instances.some((i) => i.id === instanceFilter)) {
      setInstanceFilter('all');
    }
  }, [arrConnections, instances, instanceFilter, setInstanceFilter]);

  // Apply monitored + instance filters client-side.
  const filteredEvents = useMemo(() => {
    let list = events;
    if (monitoredOnly) list = list.filter((e) => e.monitored);
    if (instanceFilter !== 'all') list = list.filter((e) => e.instanceId === instanceFilter);
    if (!showScheduled) list = list.filter((e) => e.origin !== 'scheduled' && !e.scheduleLabel);
    // Every view lists a day's events in this order (all-day first, then by time).
    return [...list].sort(compareCalendarEvents);
  }, [events, monitoredOnly, instanceFilter, showScheduled]);

  const agendaTargetDateKey = useMemo(() => {
    if (filteredEvents.length === 0) return undefined;

    const dayKeys = Array.from(
      new Set(filteredEvents.map((event) => calendarEventDayKey(event)))
    ).sort((a, b) => a.localeCompare(b));

    const todayKey = format(new Date(), 'yyyy-MM-dd');
    if (dayKeys.includes(todayKey)) return todayKey;

    return dayKeys.find((key) => key > todayKey);
  }, [filteredEvents]);

  useEffect(() => {
    if (!autoFocusPendingRef.current) return;

    if (autoFocusWaitForLoadRef.current) {
      if (loading) {
        autoFocusSawLoadingRef.current = true;
        return;
      }
      if (!autoFocusSawLoadingRef.current) return;
    } else if (loading) {
      return;
    }
    // Wait for the toolbar measurement (re-runs when it lands), after the
    // loading bookkeeping above so a fast load isn't missed in the meantime.
    if (!stickyOffset) return;

    const rafId = window.requestAnimationFrame(() => {
      let done = false;

      if (calendarView === 'agenda') {
        if (!agendaTargetDateKey) {
          done = true;
        } else {
          done = agendaViewRef.current?.scrollToDate(agendaTargetDateKey) ?? false;
        }
      } else if (calendarView === 'week') {
        const todayKey = format(new Date(), 'yyyy-MM-dd');
        const target = document.querySelector<HTMLElement>(
          `[data-week-date="${todayKey}"]`
        );
        if (target) {
          target.scrollIntoView({ behavior: 'instant', block: 'start' });
          done = true;
        } else {
          const weekStart = startOfWeek(currentDate, { weekStartsOn: 1 });
          const weekEnd = endOfWeek(currentDate, { weekStartsOn: 1 });
          const now = new Date();
          if (now < weekStart || now > weekEnd) {
            done = true;
          }
        }
      }

      if (done) {
        autoFocusPendingRef.current = false;
        autoFocusWaitForLoadRef.current = false;
        autoFocusSawLoadingRef.current = false;
      }
    });

    return () => window.cancelAnimationFrame(rafId);
  }, [loading, calendarView, agendaTargetDateKey, currentDate, stickyOffset]);

  // Navigation
  function goForward() {
    if (calendarView === 'week') {
      setCurrentDate((d) => addWeeks(d, 1));
    } else {
      setCurrentDate((d) => addMonths(d, 1));
    }
  }

  function goBack() {
    if (calendarView === 'week') {
      setCurrentDate((d) => addWeeks(d, -1));
    } else {
      setCurrentDate((d) => addMonths(d, -1));
    }
  }

  function goToday() {
    setCurrentDate(new Date());
    if (calendarView === 'agenda' || calendarView === 'week') {
      autoFocusPendingRef.current = true;
      autoFocusWaitForLoadRef.current = false;
      autoFocusSawLoadingRef.current = false;
    }
  }

  // Header label
  const headerLabel = useMemo(() => {
    if (calendarView === 'week') {
      const ws = startOfWeek(currentDate, { weekStartsOn: 1 });
      const we = endOfWeek(currentDate, { weekStartsOn: 1 });
      return `${formatDate(ws, { month: 'short', day: 'numeric' })} – ${formatDate(we)}`;
    }
    return format(currentDate, 'MMMM yyyy');
  }, [calendarView, currentDate]);

  return (
    <div
      className="space-y-3 animate-content-in"
      style={{ '--calendar-sticky-offset': `${stickyOffset || 96}px` } as React.CSSProperties}
    >
      <PullToRefresh onRefresh={refetch} />
      <PageTitle>Calendar</PageTitle>
      <div ref={toolbarRef} className="page-toolbar page-toolbar-flush [--flush-pb:0.25rem] app-chrome-bar bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/80 space-y-1">
        {/* Phones: view tabs and filters share one row (CompactFilters folds
            its toggles into a ⋯ menu below xl). */}
        <div className="flex max-[17rem]:flex-wrap items-center justify-between gap-2 md:hidden">
          <ViewTabs
            value={calendarView}
            views={CALENDAR_VIEWS}
            onChange={(v) => setCalendarView(v)}
          />
          {/* gap-2: the Instance button is 44px wide, so its tap area needs no
              room past it, and Type's reaches 4px out; 320px has none to spare. */}
          <div className="flex shrink-0 items-center justify-end gap-2">
            <InstanceFilter compact instances={instances} value={instanceFilter} onChange={setInstanceFilter} />
            <CompactFilters
              typeFilter={typeFilter}
              setTypeFilter={setTypeFilter}
              monitoredOnly={monitoredOnly}
              setMonitoredOnly={setMonitoredOnly}
              showScheduled={showScheduled}
              setShowScheduled={setShowScheduled}
              showImages={showImages}
              setShowImages={setShowImages}
              onSubscribe={() => setSubscribeOpen(true)}
            />
          </div>
        </div>

        {/* Navigation row: arrows, today, period label, filters */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center min-w-0">
            <Button
              variant="ghost"
              size="icon"
              onClick={goBack}
              className="-ml-2 h-11 w-11 shrink-0"
              aria-label="Previous period"
            >
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              onClick={goForward}
              className="h-11 w-11 shrink-0"
              aria-label="Next period"
            >
              <ChevronRight className="h-4 w-4" />
            </Button>
            {/* Real 44px boxes: this row has the width, and its own padding
                comes out of the toolbar's (pb-1/space-y-1 above). */}
            <button
              onClick={goToday}
              className="h-11 min-w-11 text-[11px] font-medium text-primary hover:text-primary/80 transition-colors shrink-0 px-1"
            >
              Today
            </button>
            <span className="ml-1.5 text-sm font-semibold truncate">{headerLabel}</span>
          </div>
          <div className="items-center justify-end hidden md:flex flex-wrap gap-2">
            <ViewTabs
              value={calendarView}
              views={CALENDAR_VIEWS}
              onChange={(v) => setCalendarView(v)}
            />
            <InstanceFilter compact instances={instances} value={instanceFilter} onChange={setInstanceFilter} />
            <CompactFilters
              typeFilter={typeFilter}
              setTypeFilter={setTypeFilter}
              monitoredOnly={monitoredOnly}
              setMonitoredOnly={setMonitoredOnly}
              showScheduled={showScheduled}
              setShowScheduled={setShowScheduled}
              showImages={showImages}
              setShowImages={setShowImages}
              onSubscribe={() => setSubscribeOpen(true)}
            />
          </div>

        </div>
      </div>

      {/* Mounted only while open, so the one-time link leaves memory on close, and
          the new-link form starts from the page's current filters. */}
      {subscribeOpen && (
        <CalendarFeedDialog
          open
          onOpenChange={setSubscribeOpen}
          filters={{
            type: typeFilter === 'all' ? null : typeFilter,
            instanceId: instanceFilter === 'all' ? null : instanceFilter,
            monitoredOnly,
          }}
          instances={instances}
        />
      )}

      {/* Below lg the instance picker is a bare icon, so name the pick here. The
          type, monitored and scheduled toggles show their own state (below xl,
          the ⋯ menu's dot and checkmarks). */}
      <ActiveFilterBar
        filters={instanceFilter === 'all' ? [] : [{
          id: 'instance',
          label: instances.find((i) => i.id === instanceFilter)?.label ?? 'Instance',
          onRemove: () => setInstanceFilter('all'),
        }]}
        onClearAll={() => setInstanceFilter('all')}
      />

      {/* Error state */}
      {error && (
        <Card className="border-destructive/50">
          <CardContent className="p-3 text-sm text-destructive">
            {error}
          </CardContent>
        </Card>
      )}

      <MissingInstancesNote show={partial} />

      {/* Loading state — only on the true first load; a range/type change keeps
          the previous grid up (events stay in state) while the new range loads. */}
      {loading && events.length === 0 && <PageSpinner />}

      {/* Calendar views — render whenever the fetch has settled (so a genuinely
          empty range still shows its "No events" placeholder) or we already have
          events to keep on screen during a background refetch. */}
      {(!loading || events.length > 0) && (
        <AlertSavedContext.Provider value={onAlertSaved}>
        <InstanceLabelsContext.Provider value={instanceLabels}>
          {calendarView === 'agenda' && (
            <AgendaView ref={agendaViewRef} events={filteredEvents} showImages={showImages} stickyOffset={stickyOffset || 80} />
          )}
          {calendarView === 'month' && (
            <MonthView currentDate={currentDate} events={filteredEvents} showImages={showImages} />
          )}
          {calendarView === 'week' && (
            <WeekView currentDate={currentDate} events={filteredEvents} showImages={showImages} />
          )}
        </InstanceLabelsContext.Provider>
        </AlertSavedContext.Provider>
      )}
    </div>
  );
}
