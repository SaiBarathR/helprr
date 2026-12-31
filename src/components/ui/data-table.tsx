'use client';

import { useRouteViewState } from '@/lib/hooks/use-route-view-state';

import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight } from 'lucide-react';
import { cn } from '@/lib/utils';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

export interface DataTableColumn<T> {
  id: string;
  label: ReactNode;
  /** Default width in px. The `grow` column treats it as a minimum and absorbs leftover space. */
  width: number;
  /** Resize floor in px. */
  minWidth?: number;
  align?: 'left' | 'right' | 'center';
  /** When set (and onSort is provided), the header becomes a sort toggle for this key. */
  sortKey?: string;
  /** Absorbs leftover container width (exactly one column should set this). */
  grow?: boolean;
  /** Disable the drag-resize handle (checkbox / action columns). */
  fixed?: boolean;
  headerClassName?: string;
  cellClassName?: string;
  cell: (row: T) => ReactNode;
}

export const DATA_TABLE_PAGE_SIZES = [25, 50, 100, 250] as const;
const DEFAULT_PAGE_SIZE = 50;
const RESIZE_MIN_WIDTH = 48;
/** Pixels a resize drag moves before its direction counts (touch presses wobble). */
const RESIZE_DEAD_ZONE = 4;

interface StoredTablePrefs {
  widths?: Record<string, number>;
  pageSize?: number;
}

/**
 * The widths to show: the stored ones, as far as the container has room.
 * Widening past a column's default (stored at a wider window) gives way
 * first, shared out in proportion, so a table that fits with its defaults
 * keeps fitting (and its sticky header) instead of scrolling sideways. The
 * stored widths stay as they are for a window wide enough to show them. A
 * container too narrow for even the defaults scrolls anyway, so they apply
 * as stored there.
 */
export function fitColumnWidths(stored: number[], defaults: number[], available: number): number[] {
  const sum = (widths: number[]) => widths.reduce((total, width) => total + width, 0);
  const total = sum(stored);
  if (!available || total <= available) return stored;
  const floors = stored.map((width, i) => Math.min(width, defaults[i]));
  const room = available - sum(floors);
  if (room < 0) return stored;
  const extra = total - sum(floors);
  return stored.map((width, i) => floors[i] + Math.floor(((width - floors[i]) * room) / extra));
}

function columnFloor(col: { minWidth?: number }) {
  return col.minWidth ?? RESIZE_MIN_WIDTH;
}

function prefsKey(tableId: string) {
  return `helprr-table:${tableId}`;
}

function readStoredPrefs(tableId: string): StoredTablePrefs {
  try {
    const raw = localStorage.getItem(prefsKey(tableId));
    if (!raw) return {};
    const parsed = JSON.parse(raw) as StoredTablePrefs;
    return typeof parsed === 'object' && parsed !== null ? parsed : {};
  } catch {
    return {};
  }
}

function writeStoredPrefs(tableId: string, update: StoredTablePrefs) {
  try {
    localStorage.setItem(prefsKey(tableId), JSON.stringify({ ...readStoredPrefs(tableId), ...update }));
  } catch {
    // best-effort — prefs just don't persist
  }
}

export interface DataTableProps<T> {
  /** Stable id used to persist column widths + page size in localStorage. */
  tableId: string;
  columns: DataTableColumn<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  sortKey?: string;
  sortDir?: 'asc' | 'desc';
  onSort?: (key: string) => void;
  /** Wrap a rendered <tr> (e.g. in a QuickContextMenu). Must render the element it receives. */
  wrapRow?: (row: T, element: ReactElement) => ReactNode;
  onRowClick?: (row: T) => void;
  rowClassName?: (row: T) => string | undefined;
  /** Client-side pagination (default on). */
  paginate?: boolean;
  defaultPageSize?: number;
  /** Reset to page 1 whenever this value changes (search / filter changes). */
  resetPageKey?: unknown;
  emptyMessage?: ReactNode;
  /**
   * Keep the header row visible while the page scrolls. Only active while the
   * table fits its container: sticky needs the wrapper to not be a scroll
   * container, so when columns overflow horizontally the wrapper falls back
   * to overflow-x scrolling and the header scrolls with it.
   */
  stickyHeader?: boolean;
  /** CSS `top` for the sticky header (defaults to below the sticky page toolbar). */
  stickyHeaderTop?: string;
}

/**
 * Shared table shell: fixed-layout columns with drag-to-resize handles
 * (double-click resets), horizontal scroll instead of hiding columns,
 * sortable headers, and client-side pagination. Widths and page size persist
 * per `tableId` in localStorage.
 */
export function DataTable<T>({
  tableId,
  columns,
  rows,
  rowKey,
  sortKey,
  sortDir = 'desc',
  onSort,
  wrapRow,
  onRowClick,
  rowClassName,
  paginate = true,
  defaultPageSize = DEFAULT_PAGE_SIZE,
  resetPageKey,
  emptyMessage,
  stickyHeader = false,
  stickyHeaderTop = 'calc(var(--header-height, 0px) + var(--page-toolbar-height, 2.75rem))',
}: DataTableProps<T>) {
  // Lazy initializers read the persisted prefs; the SSR guard keeps them inert
  // on the server (in practice the table only mounts client-side, after the
  // page's data query resolves, so there is no hydration-mismatch window).
  const [widthOverrides, setWidthOverrides] = useState<Record<string, number>>(() =>
    typeof window === 'undefined' ? {} : readStoredPrefs(tableId).widths ?? {},
  );
  const [pageSize, setPageSize] = useState(() => {
    if (typeof window === 'undefined') return defaultPageSize;
    const stored = readStoredPrefs(tableId).pageSize;
    return stored && (DATA_TABLE_PAGE_SIZES as readonly number[]).includes(stored)
      ? stored
      : defaultPageSize;
  });
  const resetSignature = JSON.stringify(resetPageKey) ?? '';
  const [pageState, setPageState] = useRouteViewState(`table:${tableId}:page`, { page: 1, resetSignature });
  const page = pageState.resetSignature === resetSignature ? pageState.page : 1;
  const setPage = useCallback((next: number) => setPageState({ page: next, resetSignature }), [resetSignature, setPageState]);
  useEffect(() => {
    if (pageState.resetSignature !== resetSignature) setPage(1);
  }, [pageState.resetSignature, resetSignature, setPage]);
  const containerRef = useRef<HTMLDivElement | null>(null);
  // Live drag state kept in a ref; only the resulting width goes through setState.
  const dragRef = useRef<{ columnId: string; startX: number; shownWidth: number; storedWidth: number; appliedWidth: number; direction: 0 | 1 | -1 } | null>(null);

  // The scroll wrapper's width, measured below for a sticky header; 0 (no
  // cap) until then or without one.
  const [availableWidth, setAvailableWidth] = useState(0);
  const storedWidths = useMemo(
    () => columns.map((col) => Math.max(columnFloor(col), widthOverrides[col.id] ?? col.width)),
    [columns, widthOverrides],
  );
  const defaultWidths = useMemo(
    () => columns.map((col) => Math.max(columnFloor(col), col.width)),
    [columns],
  );
  const appliedWidths = useMemo(() => {
    const widths = fitColumnWidths(storedWidths, defaultWidths, availableWidth);
    return new Map(columns.map((col, i) => [col.id, widths[i]]));
  }, [columns, storedWidths, defaultWidths, availableWidth]);
  const widthOf = useCallback(
    (col: DataTableColumn<T>) => appliedWidths.get(col.id) ?? col.width,
    [appliedWidths],
  );

  // min-width = sum of column widths, so narrow containers scroll horizontally
  // instead of crushing (or hiding) columns.
  const totalWidth = useMemo(
    () => columns.reduce((sum, col) => sum + widthOf(col), 0),
    [columns, widthOf],
  );

  const handleResizeStart = useCallback((e: React.PointerEvent<HTMLSpanElement>, col: DataTableColumn<T>) => {
    e.preventDefault();
    e.stopPropagation();
    // Widening starts from the width on screen: the grow column shows wider
    // than its stored minimum, and starting from that minimum snapped it
    // narrower by the leftover space. Narrowing lowers the stored width, so
    // for the grow column a narrower drag lowers its minimum rather than
    // saving its (wide) on-screen width as one.
    // The way a drag goes is decided once, past a few pixels, so a wobble or
    // a drag that comes back past its start can't save the wide on-screen
    // width as the grow column's minimum. A widening drag never narrows.
    // A table that fits stays fitting: a column widens only into the room
    // left (for the grow column, none: it already takes it all). A widening
    // drag that the room stops saves nothing, so a width stored at a wider
    // window survives a drag in a narrower one.
    const index = columns.indexOf(col);
    const storedWidth = storedWidths[index];
    const appliedWidth = widthOf(col);
    const shownWidth = e.currentTarget.parentElement?.getBoundingClientRect().width || appliedWidth;
    const maxWidth = availableWidth > 0 && totalWidth <= availableWidth
      ? appliedWidth + availableWidth - totalWidth
      : Infinity;
    // The stored width that shows this column `width` wide, the others
    // keeping theirs. While widths are fitted (see fitColumnWidths) the two
    // differ, so a narrowing drag searches for it: what a column shows never
    // shrinks as its stored width grows. The column then follows the pointer.
    const storedFor = (width: number) => {
      const trial = [...storedWidths];
      let low = columnFloor(col);
      let high = Math.max(low, storedWidth);
      while (low < high) {
        trial[index] = Math.floor((low + high) / 2);
        if (fitColumnWidths(trial, defaultWidths, availableWidth)[index] >= width) high = trial[index];
        else low = trial[index] + 1;
      }
      return low;
    };
    dragRef.current = { columnId: col.id, startX: e.clientX, shownWidth, storedWidth, appliedWidth, direction: 0 };
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);

    const onMove = (ev: globalThis.PointerEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      const delta = ev.clientX - drag.startX;
      if (!drag.direction) {
        if (Math.abs(delta) < RESIZE_DEAD_ZONE) return;
        drag.direction = delta > 0 ? 1 : -1;
      }
      let next: number;
      if (drag.direction > 0) {
        const widened = Math.round(Math.min(maxWidth, drag.shownWidth + delta));
        next = widened > drag.shownWidth ? Math.max(drag.storedWidth, widened) : drag.storedWidth;
      } else if (delta >= 0) {
        // Back at (or past) its start: keep the stored width. While fitted,
        // one shown pixel stands for several stored ones, and the search
        // would return the smallest that shows this width.
        next = drag.storedWidth;
      } else {
        next = storedFor(Math.round(Math.max(columnFloor(col), drag.appliedWidth + delta)));
      }
      setWidthOverrides((prev) => (
        Math.max(columnFloor(col), prev[drag.columnId] ?? col.width) === next ? prev : { ...prev, [drag.columnId]: next }
      ));
    };
    const onUp = () => {
      const moved = Boolean(dragRef.current?.direction);
      dragRef.current = null;
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', onUp);
      handle.removeEventListener('pointercancel', onUp);
      // A press that never left the dead zone changed nothing to save.
      if (!moved) return;
      // Read the committed value out of state via the updater so we persist
      // exactly what the last move landed on.
      setWidthOverrides((prev) => {
        writeStoredPrefs(tableId, { widths: prev });
        return prev;
      });
    };
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', onUp);
    handle.addEventListener('pointercancel', onUp);
  }, [availableWidth, columns, defaultWidths, storedWidths, tableId, totalWidth, widthOf]);

  const handleResizeReset = useCallback((col: DataTableColumn<T>) => {
    setWidthOverrides((prev) => {
      if (!(col.id in prev)) return prev;
      const next = { ...prev };
      delete next[col.id];
      writeStoredPrefs(tableId, { widths: next });
      return next;
    });
  }, [tableId]);

  // Pagination derives from clamped page so shrinking row sets can't strand
  // the view on an empty page.
  const pageCount = paginate ? Math.max(1, Math.ceil(rows.length / pageSize)) : 1;
  const currentPage = Math.min(page, pageCount);
  const pageRows = useMemo(
    () => (paginate ? rows.slice((currentPage - 1) * pageSize, currentPage * pageSize) : rows),
    [rows, paginate, currentPage, pageSize],
  );

  const goToPage = useCallback((next: number) => {
    setPage(next);
    // Jump back to the top of the table (offset for sticky toolbars).
    containerRef.current?.scrollIntoView({ block: 'start', behavior: 'instant' });
  }, [setPage]);

  const changePageSize = useCallback((value: string) => {
    const size = Number(value);
    if (!Number.isFinite(size) || size <= 0) return;
    setPageSize(size);
    setPage(1);
    writeStoredPrefs(tableId, { pageSize: size });
  }, [setPage, tableId]);

  // Sticky headers only work while the wrapper is NOT a scroll container, so
  // measure horizontal overflow and fall back to scrolling when columns don't
  // fit (narrow viewports). The wrapper's width also caps the stored widths,
  // which keeps a table that fits with its defaults sticky.
  const scrollWrapRef = useRef<HTMLDivElement>(null);
  const tableRef = useRef<HTMLTableElement>(null);
  const [overflowsX, setOverflowsX] = useState(false);
  // Before paint, so stored widths that don't fit never show for a frame.
  useLayoutEffect(() => {
    if (!stickyHeader) return;
    const el = scrollWrapRef.current;
    const table = tableRef.current;
    if (!el || !table) return;
    // The last resize grip overhangs the table; only column width counts.
    const check = () => {
      setAvailableWidth(el.clientWidth);
      setOverflowsX(table.getBoundingClientRect().width > el.clientWidth + 1);
    };
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    ro.observe(table);
    return () => ro.disconnect();
  }, [stickyHeader, totalWidth]);
  const stickyActive = stickyHeader && !overflowsX;

  const alignClass = (align?: 'left' | 'right' | 'center') =>
    align === 'right' ? 'text-right' : align === 'center' ? 'text-center' : 'text-left';

  const rangeStart = rows.length === 0 ? 0 : (currentPage - 1) * pageSize + 1;
  const rangeEnd = Math.min(rows.length, currentPage * pageSize);

  return (
    <div
      ref={containerRef}
      // overflow-clip (not hidden) when sticky: overflow:hidden creates a
      // scroll container, which would anchor the sticky header to this box
      // instead of the viewport.
      className={cn('rounded-xl bg-card', stickyActive ? 'overflow-clip' : 'overflow-hidden')}
      style={{ scrollMarginTop: 'calc(var(--header-height, 0px) + 7rem)' }}
    >
      <div
        ref={scrollWrapRef}
        data-scroll-restoration-key={`table:${tableId}`}
        className={stickyActive ? 'overflow-x-clip' : 'overflow-x-auto overscroll-x-contain'}
      >
        <table ref={tableRef} className="w-full text-sm table-fixed" style={{ minWidth: totalWidth }}>
          <colgroup>
            {columns.map((col) => (
              // The grow column keeps no fixed width, even once resized: its
              // width counts toward the table's min-width (so dragging it wider
              // works) and it still absorbs the leftover space. Fixing it would
              // hand that space to every other column instead.
              <col key={col.id} style={col.grow ? { minWidth: widthOf(col) } : { width: widthOf(col) }} />
            ))}
          </colgroup>
          <thead>
            <tr className="border-b border-border/50 text-xs text-muted-foreground">
              {columns.map((col, index) => (
                <th
                  key={col.id}
                  className={cn(
                    'relative px-3 py-2 font-medium select-none',
                    stickyActive && 'sticky bg-card border-b border-border/50',
                    alignClass(col.align),
                    col.headerClassName,
                  )}
                  // Each sticky cell is its own stack, painted over the cell
                  // before it, so z-index counts down (staying under the page
                  // toolbar's 30): the resize grip that overhangs into the next
                  // cell stays on top and grabbable.
                  style={stickyActive ? { top: stickyHeaderTop, zIndex: 10 + columns.length - index } : undefined}
                >
                  {col.sortKey && onSort ? (
                    <button
                      type="button"
                      className={cn(
                        'inline-flex max-w-full items-center gap-0.5 font-medium transition-colors hover:text-foreground',
                        col.align === 'right' && 'flex-row-reverse',
                        sortKey === col.sortKey && 'text-foreground',
                      )}
                      onClick={() => onSort(col.sortKey!)}
                    >
                      <span className="truncate">{col.label}</span>
                      {sortKey === col.sortKey && (
                        sortDir === 'asc'
                          ? <ArrowUp className="h-3 w-3 shrink-0" />
                          : <ArrowDown className="h-3 w-3 shrink-0" />
                      )}
                    </button>
                  ) : typeof col.label === 'string' ? (
                    <span className="block truncate">{col.label}</span>
                  ) : (
                    // Node labels (e.g. a select-all checkbox) must not sit in
                    // a truncate wrapper — its overflow:hidden clips them in
                    // narrow fixed columns.
                    col.label
                  )}
                  {!col.fixed && (
                    <span
                      role="separator"
                      aria-orientation="vertical"
                      aria-label={`Resize column`}
                      className="group/resize absolute inset-y-0 -right-1.5 z-10 flex w-3 cursor-col-resize items-center justify-center"
                      style={{ touchAction: 'none' }}
                      onPointerDown={(e) => handleResizeStart(e, col)}
                      onDoubleClick={() => handleResizeReset(col)}
                    >
                      <span className="h-4 w-px bg-border transition-colors group-hover/resize:h-full group-hover/resize:w-0.5 group-hover/resize:bg-primary" />
                    </span>
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-border/50">
            {pageRows.length === 0 && (
              <tr>
                <td colSpan={columns.length} className="px-3 py-8 text-center text-muted-foreground">
                  {emptyMessage ?? 'No results.'}
                </td>
              </tr>
            )}
            {pageRows.map((row) => {
              const tr = (
                <tr
                  onClick={onRowClick ? () => onRowClick(row) : undefined}
                  className={cn(
                    'transition-colors hover:bg-muted/30',
                    onRowClick && 'cursor-pointer',
                    rowClassName?.(row),
                  )}
                >
                  {columns.map((col) => (
                    <td
                      key={col.id}
                      className={cn('px-3 py-2', alignClass(col.align), col.cellClassName)}
                    >
                      {col.cell(row)}
                    </td>
                  ))}
                </tr>
              );
              return (
                <Fragment key={rowKey(row)}>
                  {wrapRow ? wrapRow(row, tr) : tr}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      {paginate && rows.length > DATA_TABLE_PAGE_SIZES[0] && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/50 px-3 py-1.5">
          <span className="text-xs text-muted-foreground tabular-nums">
            {rangeStart}&ndash;{rangeEnd} of {rows.length.toLocaleString()}
          </span>
          <div className="flex items-center gap-1">
            <Select value={String(pageSize)} onValueChange={changePageSize}>
              <SelectTrigger aria-label="Rows per page" size="sm" className="h-8 gap-1 border-none bg-transparent px-2 text-xs text-muted-foreground shadow-none">
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="end">
                {DATA_TABLE_PAGE_SIZES.map((size) => (
                  <SelectItem key={size} value={String(size)}>{size} / page</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <button
              type="button"
              className="flex h-8 min-w-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40 disabled:hover:bg-transparent"
              onClick={() => goToPage(currentPage - 1)}
              disabled={currentPage <= 1}
              aria-label="Previous page"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <span className="px-1 text-xs text-muted-foreground tabular-nums">
              {currentPage} / {pageCount}
            </span>
            <button
              type="button"
              className="flex h-8 min-w-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40 disabled:hover:bg-transparent"
              onClick={() => goToPage(currentPage + 1)}
              disabled={currentPage >= pageCount}
              aria-label="Next page"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
