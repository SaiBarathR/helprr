// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  me: null as null | { role: string; capabilities: Record<string, boolean> },
  size: { width: 600, height: 300 },
  free: undefined as undefined | number,
}));
vi.mock('@/components/permission-provider', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/permission-provider')>()),
  useMe: () => mocks.me,
}));
vi.mock('@/lib/widgets/use-widget-data', () => ({
  useWidgetData: () => ({ data: { totalMovies: 10, totalSeries: 5, activeDownloads: 0, jellyfin: { episodeCount: 321 }, diskSpace: mocks.free === undefined ? undefined : [{ freeSpace: mocks.free }] }, loading: false }),
}));
vi.mock('@/lib/widgets/use-element-size', () => ({ useElementSize: () => ({ ref: { current: null }, ...mocks.size }) }));
vi.mock('@/components/ui/app-link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a>,
}));

import { StatsGridWidget } from './stats-grid-widget';

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const links = () => [...container.querySelectorAll('a')].map((a) => a.getAttribute('href'));

describe('StatsGridWidget', () => {
  it('links a tile only to a page the member may open', () => {
    mocks.me = { role: 'member', capabilities: { 'movies.view': true, 'series.view': true, 'activity.view': false } };
    act(() => root.render(<StatsGridWidget refreshInterval={30_000} />));
    expect(links()).toEqual(['/movies', '/series']);
    expect(container.textContent).toContain('Downloading');
  });

  it('counts episodes only for a member who may see series', () => {
    mocks.me = { role: 'member', capabilities: { 'movies.view': true } };
    act(() => root.render(<StatsGridWidget refreshInterval={30_000} />));
    expect(container.textContent).not.toContain('321 eps');
    mocks.me = { role: 'member', capabilities: { 'series.view': true } };
    act(() => root.render(<StatsGridWidget refreshInterval={60_000} />));
    expect(container.textContent).toContain('321 eps');
  });

  it('stacks the tiles as one-line rows when a 2×2 tile would be too narrow', () => {
    mocks.me = { role: 'admin', capabilities: {} };
    const grid = () => container.querySelector<HTMLElement>('[style*="grid-template-columns"]')!;
    act(() => root.render(<StatsGridWidget refreshInterval={30_000} />));
    expect(grid().style.gridTemplateColumns).toBe('repeat(2, minmax(0, 1fr))');
    // A colSpan-4 cell beside an expanded sidebar at 820px.
    mocks.size = { width: 155, height: 174 };
    act(() => root.render(<StatsGridWidget refreshInterval={30_000} />));
    expect(grid().style.gridTemplateColumns).toBe('minmax(0, 1fr)');
    mocks.size = { width: 600, height: 300 };
  });

  it('steps the type down in the phone strip when a tile is under 84px', () => {
    mocks.me = { role: 'admin', capabilities: {} };
    const value = () => [...container.querySelectorAll<HTMLElement>('div')].find((el) => el.textContent === '10' && el.children.length === 0)!;
    // The one-row strip on a 375 phone: 333 × 66, so ~81px tiles.
    mocks.size = { width: 333, height: 66 };
    act(() => root.render(<StatsGridWidget refreshInterval={30_000} />));
    expect(value().style.fontSize).toBe('14px');
    // A 390 phone (348 wide, ~85px tiles) keeps the regular size.
    mocks.size = { width: 348, height: 66 };
    act(() => root.render(<StatsGridWidget refreshInterval={30_000} />));
    expect(value().style.fontSize).toBe('16px');
    mocks.size = { width: 600, height: 300 };
  });

  it('keeps the free space short enough for a phone tile', () => {
    mocks.me = { role: 'admin', capabilities: {} };
    const shown = (free: number) => {
      mocks.free = free;
      act(() => root.render(<StatsGridWidget key={free} refreshInterval={30_000} />));
      return container.textContent;
    };
    expect(shown(229.9 * 1024 ** 3)).toContain('230 GB');
    expect(shown(22.9 * 1024 ** 3)).toContain('22.9 GB');
    mocks.free = undefined;
  });

  it('links every tile for an admin', () => {
    mocks.me = { role: 'admin', capabilities: {} };
    act(() => root.render(<StatsGridWidget refreshInterval={30_000} />));
    expect(links()).toEqual(['/movies', '/series', '/activity']);
  });
});
