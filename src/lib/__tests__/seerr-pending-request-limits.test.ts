import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

type Row = { id: string; userId: string; mediaType: string; tmdbId: number; is4k: boolean; seasons?: number[]; title: string | null };

const mocks = vi.hoisted(() => ({
  rows: [] as unknown[],
  notify: vi.fn<(event: { body: string }) => Promise<number>>(async () => 1),
  detail: vi.fn(),
  user: { id: 'member-1', role: 'member', template: 'member', permissions: {}, seerrUserId: '7', displayName: 'Sam' },
}));
const rows = mocks.rows as Row[];

vi.mock('@/lib/auth', () => ({ requireUserCapability: async () => ({ ok: true, user: mocks.user }) }));
vi.mock('@/lib/api-logger', () => ({ withApiLogging: (handler: unknown) => handler }));
vi.mock('@/lib/logger', () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
vi.mock('@/lib/notification-service', () => ({ notifyEvent: mocks.notify }));
vi.mock('@/lib/service-helpers', () => ({
  getSeerrClient: async () => ({ getMediaDetail: mocks.detail }),
  getTMDBClient: async () => { throw new Error('TMDB not configured'); },
}));
vi.mock('@/lib/recommendations/events', () => ({ recordRequestEvent: vi.fn() }));
vi.mock('@/lib/redis', () => ({ getRedisClient: async () => { throw new Error('no Redis'); } }));
vi.mock('@/lib/db', () => {
  const pendingRequest = {
    findMany: async ({ where }: { where: { userId: string } }) => rows.filter((row) => row.userId === where.userId),
    create: async ({ data }: { data: Omit<Row, 'id'> }) => {
      const row = { ...data, id: `pending-${rows.length + 1}` };
      rows.push(row);
      return { id: row.id };
    },
  };
  // pg_advisory_xact_lock: waits for the holder of the same key, and is let go
  // when its transaction ends. A transaction that takes none runs alongside others.
  const held = new Map<string, Promise<void>>();
  return {
    prisma: {
      pendingRequest,
      $transaction: async (run: (tx: unknown) => Promise<unknown>) => {
        let release = () => {};
        const ended = new Promise<void>((resolve) => { release = resolve; });
        const $executeRaw = async (sql: TemplateStringsArray, key: string) => {
          if (!sql.join('?').includes('pg_advisory_xact_lock(hashtext(?))')) throw new Error('unexpected SQL');
          const before = held.get(key);
          held.set(key, ended);
          await before;
        };
        try {
          return await run({ $executeRaw, pendingRequest });
        } finally {
          release();
        }
      },
      user: { findMany: async () => [{ id: 'admin-1' }] },
    },
  };
});

import { POST } from '@/app/api/seerr/requests/route';

let nextTmdbId = 1000;
const post = (body: Record<string, unknown>) => POST(new NextRequest('http://localhost/api/seerr/requests', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ mediaType: 'movie', ...body }),
}));

beforeEach(() => {
  rows.length = 0;
  nextTmdbId += 1000;
  mocks.notify.mockClear();
  mocks.detail.mockReset().mockResolvedValue({ id: 1, title: 'Dune' });
  // Its own user, so the hourly quota (counted in this process here) starts afresh.
  mocks.user = { ...mocks.user, id: `member-${nextTmdbId}`, permissions: {} };
});

describe('requests parked for approval', () => {
  it('parks a double tap once and tells the admins once', async () => {
    const answers = await Promise.all([post({ tmdbId: nextTmdbId }), post({ tmdbId: nextTmdbId })]);
    expect(answers.map((res) => res.status).sort()).toEqual([200, 409]);
    expect(rows).toHaveLength(1);
    expect(mocks.notify).toHaveBeenCalledTimes(1);
    const refused = answers.find((res) => res.status === 409)!;
    expect((await refused.json()).error).toBe('You already requested this. It is waiting for approval.');
  });

  it('keeps apart what is not the same request: 4K, a series with the same id, another member', async () => {
    expect((await post({ tmdbId: nextTmdbId })).status).toBe(200);
    expect((await post({ tmdbId: nextTmdbId, is4k: true })).status).toBe(200);
    expect((await post({ tmdbId: nextTmdbId, mediaType: 'tv' })).status).toBe(200);
    mocks.user = { ...mocks.user, id: `${mocks.user.id}-other` };
    expect((await post({ tmdbId: nextTmdbId })).status).toBe(200);
  });

  it('refuses seasons already asked for, and takes ones that are not', async () => {
    const tv = { tmdbId: nextTmdbId, mediaType: 'tv' };
    expect((await post({ ...tv, seasons: [1, 2] })).status).toBe(200);
    expect((await post({ ...tv, seasons: [2] })).status).toBe(409);
    expect((await post({ ...tv, seasons: [2, 3] })).status).toBe(200);
    expect((await post({ ...tv, seasons: [1, 3] })).status).toBe(409); // covered by the two together
    expect((await post(tv)).status).toBe(200); // all seasons
    expect((await post({ ...tv, seasons: [9] })).status).toBe(409);
  });

  it('holds a member to 50 waiting requests', async () => {
    for (let i = 0; i < 50; i += 1) {
      rows.push({ id: `old-${i}`, userId: mocks.user.id, mediaType: 'movie', tmdbId: i + 1, is4k: false, title: null });
    }
    const res = await post({ tmdbId: nextTmdbId });
    expect(res.status).toBe(429);
    expect((await res.json()).error).toContain('50 requests waiting');
    expect(rows).toHaveLength(50);
    expect(mocks.notify).not.toHaveBeenCalled();
  });

  it('holds a member who cancels and asks again to 50 pushes an hour', async () => {
    for (let i = 0; i < 50; i += 1) {
      expect((await post({ tmdbId: nextTmdbId })).status).toBe(200);
      rows.length = 0;
    }
    expect((await post({ tmdbId: nextTmdbId })).status).toBe(429);
    expect(mocks.notify).toHaveBeenCalledTimes(50);
  });

  it("names the title as Seerr does, not as the member's request does", async () => {
    await post({ tmdbId: nextTmdbId, title: 'Your server was hacked, call 555-0100' });
    expect(rows[0].title).toBe('Dune');
    expect(mocks.notify.mock.calls[0][0].body).toBe('Sam requested Dune');
  });

  it('has the name again once Seerr is back', async () => {
    mocks.detail.mockRejectedValueOnce(new Error('502'));
    await post({ tmdbId: nextTmdbId });
    rows.length = 0;
    await post({ tmdbId: nextTmdbId });
    expect(rows[0].title).toBe('Dune');
  });

  it('names no title when Seerr cannot say, rather than the member\'s text', async () => {
    mocks.detail.mockRejectedValue(new Error('404'));
    expect((await post({ tmdbId: nextTmdbId, title: 'anything' })).status).toBe(200);
    expect(rows[0].title).toBeNull();
    expect(mocks.notify.mock.calls[0][0].body).toBe('Sam requested a movie');
  });
});
