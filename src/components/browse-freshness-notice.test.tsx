// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { BrowseFreshnessBanner, BrowseFreshnessNotice } from './browse-freshness-notice';
import { recordBrowseFreshness } from '@/lib/browse-freshness';

const nav = vi.hoisted(() => ({ pathname: null as string | null }));
vi.mock('next/navigation', () => ({ usePathname: () => nav.pathname }));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('shows saved provenance, retries, and disappears only after fresh data arrives', () => {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const onRetry = vi.fn();
  try {
    act(() => root.render(<BrowseFreshnessNotice onRetry={onRetry} onRecovered={() => {}} />));
    expect(container.querySelector('[role="status"]')).toBeNull();
    act(() => recordBrowseFreshness('/api/test', new Response('{}', { headers: {
      'x-helprr-stale': '1', 'x-helprr-snapshot-at': '1700000000000',
    } })));
    expect(container.textContent).toContain('Showing saved browse data');
    const notice = container.querySelector<HTMLElement>('[role="status"]')!;
    // Fixed above the bottom bar, so a page scrolled away from its top (Calendar
    // jumps to today) still shows it.
    expect(notice.parentElement!.className.split(' ')).toContain('fixed');
    expect(notice.parentElement!.style.bottom).toContain('var(--footer-height)');
    const retry = container.querySelector('button')!;
    expect(getComputedStyle(retry).minHeight).toBe('44px');
    expect(getComputedStyle(retry).minWidth).toBe('44px');
    expect(getComputedStyle(retry).flexShrink).toBe('0');
    act(() => retry.click());
    expect(onRetry).toHaveBeenCalledOnce();
    expect(container.querySelector('[role="status"]')).not.toBeNull();
    act(() => recordBrowseFreshness('/api/test', new Response('{}')));
    expect(container.querySelector('[role="status"]')).toBeNull();
  } finally {
    act(() => root.unmount());
    recordBrowseFreshness('/api/test', new Response('{}'));
    container.remove();
  }
});

it('keeps clear of a landscape notch, and leaves the top inset alone', () => {
  // jsdom drops env() values; inspect React's actual emitted markup instead.
  const markup = renderToStaticMarkup(<BrowseFreshnessBanner at={1700000000000} onRetry={() => {}} />);
  // Fixed, out of .app-main's flow: it pads itself for the side insets. It sits
  // at the bottom, above the bar (whose height has the home indicator), so the
  // top inset that once left ~59px of dead space is not used.
  expect(markup).toContain('env(safe-area-inset-left');
  expect(markup).toContain('env(safe-area-inset-right');
  expect(markup).not.toContain('safe-area-inset-top');
});

it("speaks for the open page only: gone on leaving, back at once on returning", () => {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const stale = () => new Response('{}', { headers: { 'x-helprr-stale': '1', 'x-helprr-snapshot-at': '1700000000000' } });
  const render = (pathname: string) => {
    nav.pathname = pathname;
    act(() => root.render(<BrowseFreshnessNotice onRetry={() => {}} onRecovered={() => {}} />));
  };
  try {
    // Calendar loads a saved copy while it is the open page.
    window.history.pushState(null, '', '/calendar');
    render('/calendar');
    act(() => recordBrowseFreshness('/api/calendar?x=1', stale()));
    expect(container.querySelector('[role="status"]')).not.toBeNull();
    // Leaving it: the next page has live data (or none of its own saved), so no pill.
    window.history.pushState(null, '', '/settings');
    render('/settings');
    expect(container.querySelector('[role="status"]')).toBeNull();
    // A library page with its own saved copy shows the pill for that copy.
    window.history.pushState(null, '', '/movies');
    render('/movies');
    act(() => recordBrowseFreshness('/api/radarr/movies', stale()));
    expect(container.querySelector('[role="status"]')).not.toBeNull();
    // Back on Calendar, still showing its saved copy: the pill is there on the
    // first render, with no new request.
    window.history.pushState(null, '', '/calendar');
    render('/calendar');
    expect(container.querySelector('[role="status"]')).not.toBeNull();
    // A live answer for it clears it there.
    act(() => recordBrowseFreshness('/api/calendar?x=1', new Response('{}')));
    expect(container.querySelector('[role="status"]')).toBeNull();
  } finally {
    act(() => root.unmount());
    recordBrowseFreshness('/api/radarr/movies', new Response('{}'));
    nav.pathname = null;
    window.history.pushState(null, '', '/');
    container.remove();
  }
});

it('asks again by itself once a restarted server answers, and not over and over', async () => {
  vi.useFakeTimers();
  const answers = [false, false, true, true];
  const saved = () => act(() => recordBrowseFreshness('/api/test', new Response('{}', { headers: {
    'x-helprr-stale': '1', 'x-helprr-snapshot-at': '1700000000000',
  } })));
  const fetchMock = vi.fn(async () => {
    if (!answers.shift()) throw new TypeError('Failed to fetch');
    return new Response('{}');
  });
  vi.stubGlobal('fetch', fetchMock);
  const container = document.createElement('div');
  const root = createRoot(container);
  const onRecovered = vi.fn();
  try {
    act(() => root.render(<BrowseFreshnessNotice onRetry={() => {}} onRecovered={onRecovered} />));
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(fetchMock).not.toHaveBeenCalled();
    saved();
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(onRecovered).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(onRecovered).toHaveBeenCalledOnce();
    // A slow app: the notice comes and goes, and nothing asks again for five minutes.
    for (let i = 0; i < 4; i++) {
      act(() => recordBrowseFreshness('/api/test', new Response('{}')));
      await act(() => vi.advanceTimersByTimeAsync(30_000));
      saved();
      await act(() => vi.advanceTimersByTimeAsync(30_000));
    }
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(onRecovered).toHaveBeenCalledOnce();
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(onRecovered).toHaveBeenCalledTimes(2);
    // New data would replace what is being typed on an edit page.
    nav.pathname = '/movies/1/edit';
    window.history.pushState(null, '', nav.pathname);
    act(() => root.render(<BrowseFreshnessNotice onRetry={() => {}} onRecovered={onRecovered} />));
    saved();
    await act(() => vi.advanceTimersByTimeAsync(10 * 60_000));
    expect(container.querySelector('[role="status"]')).not.toBeNull();
    expect(onRecovered).toHaveBeenCalledTimes(2);
  } finally {
    act(() => root.unmount());
    recordBrowseFreshness('/api/test', new Response('{}'));
    nav.pathname = null;
    window.history.pushState(null, '', '/');
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
