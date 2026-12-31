'use client';

import Link from '@/components/ui/app-link';
import { Film, Tv, Download, HardDrive } from 'lucide-react';
import { useWidgetData } from '@/lib/widgets/use-widget-data';
import { fetchServicesStats } from '@/lib/widgets/widget-fetchers';
import { useElementSize } from '@/lib/widgets/use-element-size';
import { hasCapability, useMe } from '@/components/permission-provider';
import { formatBytes } from '@/lib/format';
import type { WidgetProps } from '@/lib/widgets/types';
import { Eyebrow, FONT_DISPLAY, FONT_MONO, HPR, ICON_HIDE_HEIGHT_THRESHOLD, ICON_HIDE_THRESHOLD, mix } from './bento-primitives';

interface Tile {
  icon: React.ReactNode;
  label: string;
  value: string | number;
  sub?: string;
  color: string;
  href?: string;
}

export function StatsGridWidget({
  refreshInterval,
  editMode = false,
  narrow = false,
}: WidgetProps) {
  const { ref, width, height } = useElementSize<HTMLDivElement>();
  const me = useMe();
  const isVertical = height > 0 && height < ICON_HIDE_HEIGHT_THRESHOLD;
  // A small desktop-grid span (e.g. colSpan 4 in a ~600px tablet content area)
  // gives ~95px tiles — switch to compact from measured width, not just the
  // narrow prop, so values ellipsize later instead of clipping.
  const isNarrowContainer = width > 0 && width < 240;
  const compact = narrow || isVertical || isNarrowContainer;
  // In vertical mode the four tiles share a single horizontal row, so each
  // tile gets ~1/4 of the widget width instead of ~1/2.
  const tileDivisor = isVertical ? 4 : 2;
  const isSingleRow = tileDivisor === 4;
  const gap = isSingleRow ? 3 : 8;
  const tileWidth = width > 0 ? (width - gap * (tileDivisor - 1)) / tileDivisor : 0;
  // Under ~92px a 2×2 tile cuts "13.9 TB" and "Downloading" short (colSpan 4
  // beside an expanded sidebar at 820px), so the four become one-line rows,
  // value then label, in a single column.
  const isStacked = !isSingleRow && tileWidth > 0 && tileWidth < 92;
  // The phone's one-row strip gives each tile ~67px at 320 and ~81px at 375:
  // "13.8 TB", "Downloading" and "TV 5,354 eps" were cut, so the type steps
  // down, the padding tightens and the episode count gets its own line.
  const isTight = isSingleRow && tileWidth > 0 && tileWidth < 84;
  const hideIcon = isStacked || (tileWidth > 0 && height > 0 && (tileWidth < ICON_HIDE_THRESHOLD || height < ICON_HIDE_HEIGHT_THRESHOLD));
  const { data, loading } = useWidgetData({
    fetchFn: fetchServicesStats,
    refreshInterval,
    enabled: !editMode,
    cacheKey: 'services-stats',
    staleTime: refreshInterval,
  });

  const free =
    data?.diskSpace && data.diskSpace.length > 0
      // "229.9 GB" is too long for a phone's tile, and the unit was what got cut.
      ? formatBytes(data.diskSpace.reduce((acc, d) => acc + d.freeSpace, 0)).replace(/^\d{3,}\.\d+/, (n) => String(Math.round(Number(n))))
      : '--';

  const tiles: Tile[] = [
    {
      icon: <Film size={15} />,
      label: 'Movies',
      value: loading ? '–' : data?.totalMovies ?? '--',
      color: HPR.blue,
      // A tile links only to a page this user may open.
      href: hasCapability(me, 'movies.view') ? '/movies' : undefined,
    },
    {
      icon: <Tv size={15} />,
      label: 'TV',
      value: loading ? '–' : data?.totalSeries ?? '--',
      sub:
        !loading && data?.jellyfin?.episodeCount !== undefined && hasCapability(me, 'series.view')
          ? `${data.jellyfin.episodeCount.toLocaleString()} eps`
          : undefined,
      color: HPR.purple,
      href: hasCapability(me, 'series.view') ? '/series' : undefined,
    },
    {
      icon: <Download size={15} />,
      label: 'Downloading',
      value: loading ? '–' : data?.activeDownloads ?? '--',
      color: HPR.green,
      href: hasCapability(me, 'activity.view') ? '/activity' : undefined,
    },
    {
      icon: <HardDrive size={15} />,
      label: 'Free Space',
      value: free,
      color: HPR.amber,
    },
  ];

  return (
    <div ref={ref} style={{ position: 'relative', height: '100%' }}>
      {!hideIcon && <Eyebrow style={{ marginBottom: 10 }}>Overview</Eyebrow>}
      <div
        style={{
          //grid should fill all available space, but gap should be consistent regardless of size
          display: 'grid',
          gridTemplateColumns: isStacked ? 'minmax(0, 1fr)' : `repeat(${isVertical ? 4 : 2}, minmax(0, 1fr))`,
          gap: isSingleRow ? 3 : isStacked ? 4 : 8,
          marginTop: isSingleRow ? 3 : 0,
          height: `calc(100% - ${!hideIcon ? 28 : 0}px)`,
        }}

      >
        {tiles.map((t, i) => {
          const inner = (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                // Every tile fills its grid cell, so a tile with an extra line
                // (TV's episode count at 320) doesn't stand taller than the rest.
                height: '100%',
                gap: isSingleRow ? 1 : compact ? 8 : 10,
                padding: isTight ? '6px 5px' : compact ? '8px 9px' : '10px 12px',
                background: HPR.ink,
                border: `1px solid ${HPR.hairline}`,
                borderRadius: 8,
                minWidth: 0,
              }}
            >
              {!hideIcon && (
                <div
                  style={{
                    width: compact ? 28 : 32,
                    height: compact ? 28 : 32,
                    borderRadius: 7,
                    background: mix(t.color, 12),
                    color: t.color,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                  }}
                >
                  {t.icon}
                </div>
              )}
              <div style={isStacked ? { minWidth: 0, flex: 1, display: 'flex', alignItems: 'baseline', gap: 6 } : { minWidth: 0, flex: 1 }}>
                <div
                  style={{
                    flexShrink: 0,
                    fontFamily: FONT_DISPLAY,
                    fontSize: isTight ? 14 : compact ? 16 : 18,
                    color: HPR.fg,
                    fontWeight: 600,
                    lineHeight: 1.05,
                    letterSpacing: '-0.02em',
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                  }}
                >
                  {t.value}
                </div>
                <div
                  style={{
                    fontSize: isTight ? 9 : 10,
                    color: HPR.fgMute,
                    marginTop: isStacked ? 0 : 2,
                    minWidth: 0,
                    display: 'flex',
                    flexDirection: isTight ? 'column' : 'row',
                    gap: isTight ? 0 : 4,
                    alignItems: isTight ? 'flex-start' : 'baseline',
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                  }}
                >
                  {t.label}
                  {t.sub && (
                    <span
                      style={{
                        color: HPR.fgSubtle,
                        fontFamily: FONT_MONO,
                        fontSize: 9,
                        maxWidth: '100%',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}
                    >
                      {t.sub}
                    </span>
                  )}
                </div>
              </div>
            </div>
          );
          if (!t.href || editMode) {
            return <div key={i}>{inner}</div>;
          }
          return (
            <Link key={i} href={t.href} style={{ textDecoration: 'none' }}>
              {inner}
            </Link>
          );
        })}
      </div>
    </div>
  );
}
