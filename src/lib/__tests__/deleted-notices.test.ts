import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

interface Row { id: string; eventType: string; dedupeKey: string | null; body: string; metadata: unknown; createdAt: Date; userId: string | null }

const state = vi.hoisted(() => ({
  rows: [] as unknown[],
  redis: new Map<string, Map<string, number>>(),
  redisDown: false,
}));
const rows = state.rows as Row[];

// Only what the two delete routes, notifyEvent and the upcoming poll ask for.
vi.mock('@/lib/db', () => {
  const matches = (row: Row, where: { id?: string; eventType?: string; createdAt?: { gte: Date }; AND?: unknown }): boolean =>
    (where.id === undefined || row.id === where.id)
    && (where.eventType === undefined || row.eventType === where.eventType)
    && (where.createdAt === undefined || row.createdAt >= where.createdAt.gte)
    && (Array.isArray(where.AND) ? where.AND : []).every((part) => matches(row, part));
  const all = () => state.rows as Row[];
  return {
    prisma: {
      notificationHistory: {
        create: vi.fn(async ({ data }: { data: Row }) => {
          const row = { ...data, id: `h${all().length + 1}`, createdAt: new Date() };
          all().push(row);
          return row;
        }),
        update: vi.fn(),
        findMany: vi.fn(async ({ where }: { where: object }) => all().filter((row) => matches(row, where))),
        deleteMany: vi.fn(async ({ where }: { where: object }) => {
          const gone = all().filter((row) => matches(row, where));
          for (const row of gone) all().splice(all().indexOf(row), 1);
          return { count: gone.length };
        }),
      },
      pushSubscription: { findMany: vi.fn(async () => []) },
      notificationChannel: { findMany: vi.fn(async () => []) },
      user: { findMany: vi.fn(async () => []) },
    },
  };
});
vi.mock('@/lib/redis', () => ({
  getRedisClient: vi.fn(async () => {
    if (state.redisDown) throw new Error('connect ECONNREFUSED');
    const set = (key: string) => state.redis.get(key) ?? state.redis.set(key, new Map()).get(key)!;
    return {
      zAdd: async (key: string, members: Array<{ score: number; value: string }>) => {
        for (const { score, value } of members) set(key).set(value, score);
      },
      zRemRangeByScore: async (key: string, _min: unknown, max: number) => {
        for (const [value, score] of set(key)) if (score <= max) set(key).delete(value);
      },
      zRangeByScore: async (key: string, min: number) => [...set(key)].filter(([, score]) => score >= min).map(([value]) => value),
      expire: async () => true,
    };
  }),
}));
vi.mock('@/lib/auth', () => ({
  requireUserCapability: vi.fn(async () => ({ ok: true, user: { id: 'admin', role: 'admin' } })),
}));
vi.mock('@/lib/api-logger', () => ({ withApiLogging: (handler: unknown) => handler }));
vi.mock('@/lib/logger', () => ({ logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
const calendar = vi.hoisted(() => ({ items: [] as unknown[] }));
vi.mock('@/lib/service-helpers', () => ({
  getSonarrClients: vi.fn(async () => [{ connection: { id: 's1', label: 'Sonarr', isDefault: true }, client: { getCalendar: async () => calendar.items } }]),
  getRadarrClients: vi.fn(async () => []),
  getLidarrClients: vi.fn(async () => []),
}));

import { DELETE as deleteMany } from '@/app/api/notifications/route';
import { DELETE as deleteOne } from '@/app/api/notifications/[id]/route';
import { notifyEvent } from '@/lib/notification-service';
import { checkUpcoming } from '@/lib/polling/upcoming';
import type { CycleContext } from '@/lib/polling/shared';

const swipeAway = (id: string) => deleteOne(new NextRequest(`http://localhost/api/notifications/${id}`, { method: 'DELETE' }), { params: Promise.resolve({ id }) });
const clearAll = () => deleteMany(new NextRequest('http://localhost/api/notifications?all=true', { method: 'DELETE' }));
const digest = { eventType: 'activityDigest', title: 'Daily digest', body: '3 imported', dedupeKey: 'activity-digest-daily-2026-12-31' };
const poll = () => checkUpcoming({
  startedAtMs: Date.now(),
  getSettings: async () => ({ timeZone: 'UTC', upcomingNotifyMode: 'before_air', upcomingNotifyBeforeMins: 60, upcomingDailyNotifyHour: 9, notificationGroupingEnabled: true }),
} as unknown as CycleContext);
const episode = (id: number) => ({
  id, seriesId: 1, seasonNumber: 1, episodeNumber: id, title: `Part ${id}`, series: { title: 'Show' },
  airDateUtc: new Date(Date.now() + 30 * 60_000).toISOString(),
});

beforeEach(() => {
  rows.length = 0;
  state.redis.clear();
  state.redisDown = false;
});

describe('a deleted notification', () => {
  it.each([['swiped away', () => swipeAway('h1')], ['cleared with the rest', clearAll]])('is not sent again when it was %s', async (_how, remove) => {
    await notifyEvent(digest);
    expect(rows).toHaveLength(1);
    expect((await remove()).status).toBe(200);
    expect(rows).toHaveLength(0);

    await notifyEvent(digest);
    expect(rows).toHaveLength(0);
    await notifyEvent({ ...digest, dedupeKey: 'activity-digest-daily-2027-01-01' });
    expect(rows).toHaveLength(1);
  });

  it.each([['one episode', 1], ['a group of episodes', 3]])('is not sent again before its air time: %s', async (_what, count) => {
    calendar.items = Array.from({ length: count }, (_, i) => episode(i + 1));
    await poll();
    expect(rows).toHaveLength(1);
    await swipeAway('h1');

    await poll();
    expect(rows).toHaveLength(0);
  });

  it('can still be deleted while Redis is away', async () => {
    await notifyEvent(digest);
    state.redisDown = true;
    expect((await swipeAway('h1')).status).toBe(200);
    expect(rows).toHaveLength(0);
    await notifyEvent(digest);
    expect(rows).toHaveLength(1);
  });
});
