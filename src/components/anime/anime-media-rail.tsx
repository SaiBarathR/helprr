'use client';

import { useRef, useState } from 'react';
import Link from '@/components/ui/app-link';
import { FadeInImage } from '@/components/media/fade-in-image';
import { WindowedRailItems } from '@/components/jellyfin-streaming/windowed-rail-items';
import { Badge } from '@/components/ui/badge';
import { WatchlistAddDialog } from '@/components/watchlist/watchlist-add-dialog';
import { ScheduledAlertDialog } from '@/components/scheduled-alerts/scheduled-alert-dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Bell, Bookmark, Check, ChevronRight, MoreVertical, Plus, Star } from 'lucide-react';
import { QuickContextMenu, type ContextActionGroup } from '@/components/ui/quick-context-menu';
import { useAnilistContextMenu } from '@/components/anime/anilist-context-menu';
import { useIsMobile } from '@/hooks/use-is-mobile';
import { isProtectedApiImageSrc, toCachedImageSrc } from '@/lib/image';
import { buildRadarrAddParams, buildSonarrAddParams, isMovieFormat } from '@/lib/anilist-helpers';
import { useMe, hasCapability } from '@/components/permission-provider';
import { canOpenLibrary } from '@/components/discover/open-in-instances';
import { useWatchLookup } from '@/components/jellyfin/watch-status-provider';
import { PosterWatchOverlay } from '@/components/jellyfin/watch-status-indicator';
import type { AniListMediaFormat, AniListMediaType } from '@/types/anilist';
import type { DiscoverLibraryStatus } from '@/types';

interface MediaItem {
  id: number;
  title: string;
  coverImage: string | null;
  format?: AniListMediaFormat | null;
  averageScore?: number | null;
  episodes?: number | null;
  seasonYear?: number | null;
  type?: AniListMediaType | null;
  chapters?: number | null;
  volumes?: number | null;
  library?: DiscoverLibraryStatus;
}

interface AnimeMediaRailProps {
  title: string;
  items: MediaItem[];
  viewAllHref?: string;
}

type RailDialogState =
  | { kind: 'watchlist'; item: MediaItem }
  | { kind: 'schedule'; item: MediaItem };

const RAIL_CARD_SLOT_CLASS =
  'min-w-[110px] w-[110px] sm:min-w-[140px] sm:w-[140px] md:min-w-[150px] md:w-[150px] lg:min-w-[164px] lg:w-[164px] xl:min-w-[180px] xl:w-[180px] 2xl:min-w-[196px] 2xl:w-[196px] min-h-[225px] sm:min-h-[270px] md:min-h-[288px] lg:min-h-[315px] xl:min-h-[344px] 2xl:min-h-[374px] snap-start';

function RailCard({
  item,
  buildAnilistContextAction,
  onOpenWatchlist,
  onOpenSchedule,
}: {
  item: MediaItem;
  buildAnilistContextAction: ReturnType<typeof useAnilistContextMenu>['buildAnilistContextAction'];
  onOpenWatchlist: (item: MediaItem) => void;
  onOpenSchedule: (item: MediaItem) => void;
}) {
  const me = useMe();
  const isManga = item.type === 'MANGA' || item.format === 'MANGA' || item.chapters != null || item.volumes != null;
  const lookup = useWatchLookup(!isManga && item.id > 0);
  const isMobile = useIsMobile();

  // `library` is the server-annotated arr membership (Jellyfin-free, covers
  // movies and not-yet-downloaded series). The watch-status hit still matters
  // for surfaces whose data source isn't annotated (e.g. manga-detail
  // recommendations) — a hit is never a false positive.
  const watchStatus = lookup({ anilistId: item.id });
  const inLibrary = item.library?.exists === true || watchStatus != null;
  // Deep-link to the in-app detail of the library copy; ?instance= because arr
  // ids are only unique per instance (same scheme as OpenInInstances).
  // No link for a user who can't open that library: it would end on a refusal.
  const libraryHref = item.library?.exists && item.library.id != null
    && canOpenLibrary(me, item.library.type === 'movie' ? 'movie' : 'series')
    ? `${item.library.type === 'movie' ? '/movies' : '/series'}/${item.library.id}${item.library.instanceId ? `?instance=${item.library.instanceId}` : ''}`
    : null;

  const imgSrc = item.coverImage
    ? toCachedImageSrc(item.coverImage, 'anilist') || item.coverImage
    : null;

  const href = isManga ? `/anime/manga/${item.id}` : `/anime/${item.id}`;
  const metadata: string[] = [];

  if (item.format) metadata.push(item.format.replace('_', ' '));

  if (isManga) {
    if (item.chapters != null) metadata.push(`${item.chapters} ch`);
    if (item.volumes != null) metadata.push(`${item.volumes} vol`);
  } else if (item.episodes != null) {
    metadata.push(`${item.episodes} eps`);
  }

  // Actions (add / watchlist / schedule) only apply to anime, not manga.
  const showActions = !isManga;
  // Add-to-library mirrors the detail page button: a title-search hand-off to the
  // add page (list items carry no tvdb/tmdb id for an exact pre-match).
  const isMovie = isMovieFormat(item.format ?? null);
  const canAdd = showActions && !inLibrary && hasCapability(me, isMovie ? 'movies.add' : 'series.add');
  const canWatchlist = showActions && hasCapability(me, 'watchlist.edit');
  const canSchedule = showActions && hasCapability(me, 'scheduledAlerts.edit');
  const addHref = isMovie
    ? `/movies/add?${buildRadarrAddParams({ title: item.title, tmdbId: null })}`
    : `/series/add?${buildSonarrAddParams({ title: item.title, tvdbId: null })}`;

  const showDesktopOverlayActions = showActions && !isMobile;
  const anilistAction = !isManga
    ? buildAnilistContextAction({
        mediaId: item.id,
        mediaTitle: item.title,
        mediaType: 'ANIME',
        totalEpisodes: item.episodes,
      })
    : null;

  const contextGroups: ContextActionGroup[] = [
    {
      id: 'navigation',
      actions: [
        {
          id: 'open-details',
          label: 'Open details',
          icon: <ChevronRight className="h-4 w-4" />,
          href,
        },
        ...(libraryHref
          ? [{
              id: 'open-library',
              label: 'Open in library',
              icon: <Check className="h-4 w-4" />,
              href: libraryHref,
            }]
          : []),
        ...(canAdd
          ? [{
              id: 'add-library',
              label: 'Add to library',
              icon: <Plus className="h-4 w-4" />,
              href: addHref,
            }]
          : []),
      ],
    },
    {
      id: 'organize',
      actions: [
        ...(!showDesktopOverlayActions && canWatchlist
          ? [{
              id: 'watchlist',
              label: 'Add to watchlist',
              icon: <Bookmark className="h-4 w-4" />,
              onSelect: () => onOpenWatchlist(item),
            }]
          : []),
        ...(!showDesktopOverlayActions && canSchedule
          ? [{
              id: 'schedule',
              label: 'Schedule alert',
              icon: <Bell className="h-4 w-4" />,
              onSelect: () => onOpenSchedule(item),
            }]
          : []),
      ],
    },
    ...(anilistAction ? [{ id: 'anilist', actions: [anilistAction] }] : []),
  ].filter((group) => group.actions.length > 0);

  const iconClass =
    'inline-flex h-5 w-5 items-center justify-center rounded-md bg-black/55 backdrop-blur-md text-white hover:bg-black/70 transition-colors';

  return (
    <div className="relative h-full w-full group">
      {/* Desktop: individual icons overlaid on the poster's top-right. */}
      {showActions && (
        <div className="absolute top-1 right-1 z-10 hidden md:flex items-center gap-1.5">
          {canAdd && (
            <Link href={addHref} aria-label={`Add ${item.title} to library`} className={iconClass}>
              <Plus className="h-3.5 w-3.5" />
            </Link>
          )}
          {libraryHref ? (
            <Link
              href={libraryHref}
              aria-label={`Open ${item.title} in library`}
              className="inline-flex h-5 w-5 items-center justify-center rounded-md bg-black/55 backdrop-blur-md text-green-400 hover:bg-black/70 transition-colors"
            >
              <Check className="h-3 w-3" strokeWidth={3} />
            </Link>
          ) : item.library?.exists && (
            // Still marks the title as held for a user who can't open that library.
            <span
              role="img"
              aria-label="In library"
              className="inline-flex h-5 w-5 items-center justify-center rounded-md bg-black/55 backdrop-blur-md text-green-400"
            >
              <Check className="h-3 w-3" strokeWidth={3} />
            </span>
          )}
          {canWatchlist && (
            <button
              type="button"
              aria-label={`Add ${item.title} to watchlist`}
              onClick={() => onOpenWatchlist(item)}
              className={iconClass}
            >
              <Bookmark className="h-3 w-3" />
            </button>
          )}
          {canSchedule && (
            <button
              type="button"
              aria-label={`Schedule alert for ${item.title}`}
              onClick={() => onOpenSchedule(item)}
              className={iconClass}
            >
              <Bell className="h-3 w-3" />
            </button>
          )}
        </div>
      )}
      <QuickContextMenu label={`${item.title} actions`} groups={contextGroups}>
        <Link href={href} className="block">
          <div className="relative aspect-2/3 rounded-lg overflow-hidden bg-muted border border-border/30 group-hover:border-primary/40 transition-colors">
            {imgSrc ? (
              <FadeInImage
                src={imgSrc}
                alt={item.title}
                fill
                sizes="(max-width: 640px) 35vw, (max-width: 768px) 140px, (max-width: 1024px) 150px, (max-width: 1280px) 164px, (max-width: 1536px) 180px, 196px"
                className="object-cover transition-transform duration-300 group-hover:scale-105"
                responsiveProxy
                unoptimized={isProtectedApiImageSrc(imgSrc)}
              />
            ) : (
              <div className="absolute inset-0 flex items-center justify-center text-muted-foreground text-xs p-2 text-center">
                {item.title}
              </div>
            )}
            {item.averageScore != null && item.averageScore > 0 && (
              <Badge className="absolute bottom-1 right-1 text-[9px] bg-black/55 text-white gap-0.5">
                <Star className="h-2 w-2 fill-yellow-400 text-yellow-400" />
                {item.averageScore}%
              </Badge>
            )}
            <PosterWatchOverlay status={watchStatus} />
          </div>
          <p className="mt-1 text-xs font-medium leading-tight line-clamp-2">{item.title}</p>
        </Link>
      </QuickContextMenu>
      {/* Footer row: format/episode label + (mobile) the compact actions menu.
          Kept OUTSIDE the Link so tapping the menu never navigates. */}
      <div className="flex items-center justify-between gap-1 text-[11px] text-muted-foreground">
        <span className="truncate">{metadata.join(' · ')}</span>
        {(canAdd || libraryHref || canWatchlist || canSchedule) && (
          <div className="md:hidden shrink-0 -my-1">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label={`${item.title} actions`}
                  className="relative inline-flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground hover:text-foreground touch-target"
                >
                  <MoreVertical className="h-4 w-4" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-44">
                {canAdd && (
                  <DropdownMenuItem asChild>
                    <Link href={addHref}>
                      <Plus className="mr-2 h-4 w-4" />
                      Add to library
                    </Link>
                  </DropdownMenuItem>
                )}
                {libraryHref && (
                  <DropdownMenuItem asChild>
                    <Link href={libraryHref}>
                      <Check className="mr-2 h-4 w-4" />
                      Open in library
                    </Link>
                  </DropdownMenuItem>
                )}
                {canWatchlist && (
                  <DropdownMenuItem onClick={() => onOpenWatchlist(item)}>
                    <Bookmark className="mr-2 h-4 w-4" />
                    Add to watchlist
                  </DropdownMenuItem>
                )}
                {canSchedule && (
                  <DropdownMenuItem onClick={() => onOpenSchedule(item)}>
                    <Bell className="mr-2 h-4 w-4" />
                    Schedule alert
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        )}
      </div>
    </div>
  );
}

export function AnimeMediaRail({ title, items, viewAllHref }: AnimeMediaRailProps) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const { buildAnilistContextAction, drawerNode } = useAnilistContextMenu();
  const [dialog, setDialog] = useState<RailDialogState | null>(null);
  if (!items.length) return null;

  return (
    <div>
      <div className="flex items-center justify-between mb-2">
        <h2 className="text-base font-semibold">{title}</h2>
        {viewAllHref && (
          <Link href={viewAllHref} className="relative flex items-center gap-0.5 text-xs text-primary hover:underline font-medium touch-target">
            View All
            <ChevronRight className="h-3.5 w-3.5" />
          </Link>
        )}
      </div>
      <div
        ref={viewportRef}
        data-scroll-restoration-key={`anime-media:${title}`}
        className="flex gap-3 overflow-x-auto pb-2 -mx-2 px-2 scroll-px-2 md:-mx-6 md:px-6 md:scroll-px-6 scrollbar-hide snap-x snap-mandatory animate-rail-in"
      >
        <WindowedRailItems className={RAIL_CARD_SLOT_CLASS} viewportRef={viewportRef}>
          {items.map((item) => (
            <RailCard
              key={item.id}
              item={item}
              buildAnilistContextAction={buildAnilistContextAction}
              onOpenWatchlist={(next) => setDialog({ kind: 'watchlist', item: next })}
              onOpenSchedule={(next) => setDialog({ kind: 'schedule', item: next })}
            />
          ))}
        </WindowedRailItems>
      </div>
      {dialog?.kind === 'watchlist' && (
        <WatchlistAddDialog
          open
          onOpenChange={(open) => { if (!open) setDialog(null); }}
          draft={{
            source: 'ANILIST',
            externalId: String(dialog.item.id),
            mediaType: 'anime',
            title: dialog.item.title,
            year: dialog.item.seasonYear ?? null,
            posterUrl: dialog.item.coverImage ?? null,
            overview: null,
            rating: dialog.item.averageScore ?? null,
            releaseDate: null,
          }}
        />
      )}
      {dialog?.kind === 'schedule' && (
        <ScheduledAlertDialog
          open
          onOpenChange={(open) => { if (!open) setDialog(null); }}
          draft={{
            source: 'ANILIST',
            externalId: String(dialog.item.id),
            mediaType: 'anime',
            title: dialog.item.title,
            posterUrl: dialog.item.coverImage,
            href: `/anime/${dialog.item.id}`,
          }}
        />
      )}
      {drawerNode}
    </div>
  );
}
