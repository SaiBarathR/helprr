import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CalendarEvent } from '@/types';

const mocks = vi.hoisted(() => ({
  user: { id: 'u1', role: 'member', template: 'member', permissions: {} as Record<string, boolean> },
  getCachedJson: vi.fn(),
  setCachedJson: vi.fn(),
  fetchEvents: vi.fn(),
  fetchScheduled: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  requireUserCapability: async () => ({ ok: true, user: mocks.user }),
  requireUser: async () => ({ ok: true, user: mocks.user }),
}));
vi.mock('@/lib/api-logger', () => ({ withApiLogging: (fn: unknown) => fn }));
vi.mock('@/lib/app-settings', () => ({ getOrCreateAppSettings: async () => ({ timeZone: 'UTC' }) }));
vi.mock('@/lib/cache/json-cache', () => ({ getCachedJson: mocks.getCachedJson, setCachedJson: mocks.setCachedJson }));
vi.mock('@/lib/calendar-events', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/calendar-events')>()),
  fetchServiceCalendarEvents: mocks.fetchEvents,
}));
vi.mock('@/lib/scheduled-alerts/calendar', () => ({
  fetchScheduledCalendarEvents: mocks.fetchScheduled,
  mergeCalendarWithScheduled: (events: CalendarEvent[], scheduled: CalendarEvent[]) => [...events, ...scheduled],
}));

import { GET } from './route';

const event = (id: string, type: CalendarEvent['type']) => ({
  id, type, title: id, subtitle: '', date: '2026-11-20T00:00:00Z', hasFile: false, monitored: true, images: [],
}) as CalendarEvent;
const EVENTS = [event('ep', 'episode'), event('film', 'movie'), event('album', 'album')];

const get = (query = '?start=2026-11-01T00:00:00Z&end=2026-12-01T00:00:00Z') =>
  GET(new NextRequest(`http://localhost/api/calendar${query}`));
const ids = async (res: Response) => ((await res.json()) as CalendarEvent[]).map((e) => e.id);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.user.permissions = {};
  mocks.fetchScheduled.mockResolvedValue([]);
  mocks.getCachedJson.mockResolvedValue(null);
  mocks.fetchEvents.mockResolvedValue({ events: EVENTS, cacheable: true, failed: [] });
});

describe('GET /api/calendar and library access', () => {
  it('lists album releases to a user with music.view', async () => {
    expect(await ids(await get())).toEqual(['ep', 'film', 'album']);
  });

  it('leaves them out without it, fresh or from the shared cache', async () => {
    mocks.user.permissions = { 'music.view': false };
    expect(await ids(await get())).toEqual(['ep', 'film']);
    expect(mocks.setCachedJson).toHaveBeenCalledWith('calendar', expect.any(String), { events: EVENTS, failed: [] }, 120);

    mocks.getCachedJson.mockResolvedValue({ events: EVENTS, failed: [] });
    expect(await ids(await get())).toEqual(['ep', 'film']);
    expect(await ids(await get('?start=2026-11-01T00:00:00Z&end=2026-12-01T00:00:00Z&type=album'))).toEqual([]);
  });

  it.each([['series.view', ['film', 'album']], ['movies.view', ['ep', 'album']]])(
    'leaves out the releases of a library hidden by %s, fresh or cached',
    async (cap, shown) => {
      mocks.user.permissions = { [cap]: false };
      expect(await ids(await get())).toEqual(shown);
      // The shared cache still holds every event.
      expect(mocks.setCachedJson).toHaveBeenCalledWith('calendar', expect.any(String), { events: EVENTS, failed: [] }, 120);
      mocks.getCachedJson.mockResolvedValue({ events: EVENTS, failed: [] });
      expect(await ids(await get())).toEqual(shown);
    },
  );

  it("keeps the user's own reminders of a hidden library's type (which ones, scheduled-alerts/calendar decides)", async () => {
    mocks.user.permissions = { 'movies.view': false };
    mocks.fetchScheduled.mockResolvedValue([event('tmdb-film-alert', 'movie')]);
    expect(await ids(await get('?start=2026-11-01T00:00:00Z&end=2026-12-01T00:00:00Z&includeScheduled=true')))
      .toEqual(['ep', 'album', 'tmdb-film-alert']);
    expect(mocks.fetchScheduled).toHaveBeenCalledWith(expect.objectContaining({ user: mocks.user }));
  });
});

describe('GET /api/calendar release days', () => {
  it("matches release days on the device's time zone when the page sends one", async () => {
    await get('?start=2026-11-01T07:00:00Z&end=2026-12-01T07:59:59Z&tz=America/Los_Angeles');
    expect(mocks.fetchEvents).toHaveBeenCalledWith('2026-11-01T07:00:00Z', '2026-12-01T07:59:59Z', 'America/Los_Angeles', { includeUnmonitored: false });
    // Each zone has its own cache entry: the same window holds other days elsewhere.
    expect(mocks.getCachedJson.mock.calls[0][1]).toContain('America/Los_Angeles');
  });

  it("uses the app's time zone without one, or for a zone that is not real", async () => {
    await get('?start=2026-11-01T00:00:00Z&end=2026-12-01T00:00:00Z&tz=Not/AZone');
    expect(mocks.fetchEvents.mock.calls[0][2]).toBe('UTC');
    await get('?days=7');
    expect(mocks.fetchEvents.mock.calls[1][2]).toBe('UTC');
  });
});

describe('GET /api/calendar unmonitored items', () => {
  it('asks for them only when the Calendar page does, and caches the two answers apart', async () => {
    await get();
    await get('?start=2026-11-01T00:00:00Z&end=2026-12-01T00:00:00Z&unmonitored=true');
    expect(mocks.fetchEvents.mock.calls.map((call) => call[3])).toEqual([
      { includeUnmonitored: false },
      { includeUnmonitored: true },
    ]);
    const [monitoredKey, allKey] = mocks.getCachedJson.mock.calls.map((call) => call[1]);
    expect(monitoredKey).not.toBe(allKey);
  });
});

describe("GET /api/calendar today (the Today widget's days=1&fullDay=true)", () => {
  afterEach(() => vi.useRealTimers());
  const today = (tz?: string) => get(`?days=1&fullDay=true${tz ? `&tz=${encodeURIComponent(tz)}` : ''}`);
  // The window as instants (the route writes them with the zone's offset).
  const instants = (call: unknown[]) => [new Date(call[0] as string).toISOString(), new Date(call[1] as string).toISOString(), call[2]];

  it("east of UTC just after midnight, today is the device's new day, not the server's", async () => {
    // 01:59 on Nov 15 in Auckland (UTC+13) is still Nov 14 in UTC.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-14T12:59:00Z'));
    await today('Pacific/Auckland');
    expect(instants(mocks.fetchEvents.mock.calls[0])).toEqual(['2026-11-14T11:00:00.000Z', '2026-11-15T10:59:59.999Z', 'Pacific/Auckland']);
    // Its own cache entry, on its own day: another zone's today is another window.
    expect(mocks.getCachedJson.mock.calls[0][1]).toContain('2026-11-15');
    expect(mocks.getCachedJson.mock.calls[0][1]).toContain('Pacific/Auckland');
  });

  it('west of UTC just before midnight, today is still the device\'s day', async () => {
    // 23:30 on Nov 14 in Los Angeles (UTC-8) is already Nov 15 in UTC.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-15T07:30:00Z'));
    await today('America/Los_Angeles');
    expect(instants(mocks.fetchEvents.mock.calls[0])).toEqual(['2026-11-14T08:00:00.000Z', '2026-11-15T07:59:59.999Z', 'America/Los_Angeles']);
    expect(mocks.getCachedJson.mock.calls[0][1]).toContain('2026-11-14');
  });

  it("keeps the app's day without a zone, or for one that is not real", async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-15T07:30:00Z'));
    await today();
    await today('Not/AZone');
    for (const call of mocks.fetchEvents.mock.calls) {
      expect(instants(call)).toEqual(['2026-11-15T00:00:00.000Z', '2026-11-15T23:59:59.999Z', 'UTC']);
    }
    expect(mocks.getCachedJson.mock.calls[1][1]).not.toContain('Not/AZone');
  });
});

it('says when an instance did not answer, fresh or cached, to a user who may see its library', async () => {
  const partial = async () => {
    const { headers } = await get();
    return [headers.get('X-Helprr-Partial'), headers.get('Cache-Control')];
  };
  expect(await partial()).toEqual([null, expect.stringContaining('max-age=120')]);
  mocks.fetchEvents.mockResolvedValue({ events: EVENTS, cacheable: true, failed: ['sonarr'] });
  expect(await partial()).toEqual(['1', 'private, no-cache']);
  mocks.getCachedJson.mockResolvedValue({ events: EVENTS, failed: ['sonarr'] });
  expect(await partial()).toEqual(['1', 'private, no-cache']);
  mocks.user.permissions = { 'series.view': false };
  expect((await partial())[0]).toBeNull();
});
