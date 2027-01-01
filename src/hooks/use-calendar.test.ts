// @vitest-environment jsdom

import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useCalendar } from './use-calendar';

afterEach(() => vi.unstubAllGlobals());

it('refetch reloads the range in the background and settles once the new events are in', async () => {
  let release: () => void = () => {};
  const fetchMock = vi.fn(async () => Response.json([{ id: 'e1' }]));
  vi.stubGlobal('fetch', fetchMock);
  const range = { start: new Date('2026-11-01'), end: new Date('2026-11-30') };
  const { result } = renderHook(() => useCalendar(range));
  await waitFor(() => expect(result.current.loading).toBe(false));

  fetchMock.mockImplementationOnce(() => new Promise((resolve) => {
    release = () => resolve(Response.json([{ id: 'e1' }, { id: 'e2' }]));
  }));
  let settled = false;
  let refetching: Promise<void> = Promise.resolve();
  act(() => { refetching = result.current.refetch().then(() => { settled = true; }); });
  // The views keep showing the old events: no loading flag, no empty flash.
  expect(result.current.loading).toBe(false);
  expect(result.current.events).toHaveLength(1);
  expect(settled).toBe(false);

  await act(async () => { release(); await refetching; });
  expect(settled).toBe(true);
  expect(result.current.events).toHaveLength(2);
  expect(fetchMock).toHaveBeenCalledTimes(2);
  // The page's "monitored only" switch filters on the device, so it asks for every item.
  expect(new URL(String((fetchMock.mock.calls[0] as unknown[])[0]), 'http://localhost').searchParams.get('unmonitored')).toBe('true');
  // The first load may use the browser's copy (max-age); a refetch follows a
  // change it would not have, such as a saved alert.
  expect((fetchMock.mock.calls[0] as unknown[])[1]).not.toHaveProperty('cache');
  expect((fetchMock.mock.calls[1] as unknown[])[1]).toMatchObject({ cache: 'no-cache' });
});

it('reports an offline snapshot from the service worker to the shared saved-data notice', async () => {
  const { getBrowseFreshness, reloadBrowsePages } = await import('@/lib/browse-freshness');
  const savedAt = Date.now() - 60_000;
  vi.stubGlobal('fetch', vi.fn(async () => Response.json([{ id: 'e1' }], {
    headers: { 'x-helprr-stale': '1', 'x-helprr-snapshot-at': String(savedAt) },
  })));
  const range = { start: new Date('2026-10-01'), end: new Date('2026-10-31') };
  const { result, unmount } = renderHook(() => useCalendar(range));
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current.events).toHaveLength(1);
  expect(getBrowseFreshness()).toBe(savedAt);

  // The notice's Try again asks for this range too, and a live answer clears it.
  const live = vi.fn(async () => Response.json([{ id: 'e1' }]));
  vi.stubGlobal('fetch', live);
  await act(async () => { reloadBrowsePages(); });
  expect(getBrowseFreshness()).toBe(0);
  unmount();
  reloadBrowsePages();
  expect(live).toHaveBeenCalledOnce();
});

it('tells when an instance did not answer, until it is back', async () => {
  const answer = (partial: boolean) => vi.fn(async () => Response.json([], partial ? { headers: { 'X-Helprr-Partial': '1' } } : {}));
  vi.stubGlobal('fetch', answer(true));
  const range = { start: new Date('2026-09-01'), end: new Date('2026-09-30') };
  const { result } = renderHook(() => useCalendar(range));
  await waitFor(() => expect(result.current.partial).toBe(true));
  vi.stubGlobal('fetch', answer(false));
  await act(async () => { await result.current.refetch(); });
  expect(result.current.partial).toBe(false);
});
