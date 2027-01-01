import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

// Several members ask for one title. Seerr takes it once, so the others could only be declined.

type Row = { id: string; userId: string; mediaType: string; tmdbId: number; is4k: boolean; seasons: number[] | null; [key: string]: unknown };

const mocks = vi.hoisted(() => ({
  rows: [] as unknown[],
  held: new Set<string>(),
  seerrUrl: '',
  listFails: false,
  notify: vi.fn<(event: { eventType: string; body: string; userIds: string[]; ownerUserId: string }) => Promise<number>>(async () => 1),
}));
const rows = () => mocks.rows as Row[];

vi.mock('@/lib/auth', () => ({
  requireUserCapability: async () => ({ ok: true, user: { id: 'admin', role: 'admin', template: 'admin', permissions: {}, displayName: 'Boss' } }),
}));
vi.mock('@/lib/api-logger', () => ({ withApiLogging: (handler: unknown) => handler }));
vi.mock('@/lib/logger', () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
vi.mock('@/lib/redis', () => ({ getRedisClient: async () => { throw new Error('no Redis'); } }));
vi.mock('@/lib/notification-service', () => ({ notifyEvent: mocks.notify }));
vi.mock('@/lib/service-helpers', async () => {
  const { SeerrClient } = await import('@/lib/seerr-client');
  return { getSeerrClient: async () => new SeerrClient(mocks.seerrUrl, 'key') };
});
vi.mock('@/lib/db', () => {
  const remove = (id: string) => {
    const before = mocks.rows.length;
    mocks.rows = (mocks.rows as Array<{ id: string }>).filter((row) => row.id !== id);
    return before - mocks.rows.length;
  };
  const pendingRequest = {
    findUnique: async ({ where }: { where: { id: string } }) => (mocks.rows as Array<{ id: string }>).find((row) => row.id === where.id) ?? null,
    findMany: async ({ where }: { where: Record<string, unknown> }) => {
      if (mocks.listFails) throw new Error('database away');
      return (mocks.rows as Array<Record<string, unknown>>).filter((row) => Object.entries(where).every(([key, value]) => row[key] === value));
    },
    delete: async ({ where }: { where: { id: string } }) => remove(where.id),
  };
  return { prisma: {
    pendingRequest,
    $transaction: async (run: (tx: unknown) => unknown) => run({ pendingRequest, $queryRaw: async () => [{}] }),
    $executeRaw: async (_sql: unknown, id: string) => (mocks.held.has(id) ? 0 : remove(id)),
  } };
});

import { POST as approve } from '@/app/api/seerr/pending-requests/[id]/approve/route';
import { POST as approveInSeerr } from '@/app/api/seerr/requests/[id]/approve/route';

let server: Server;
// How Seerr 3.5 answers POST /request, and GET /movie/{id} or /tv/{id}.
let create: { status: number; body: unknown };
let title: unknown;

beforeAll(async () => {
  server = createServer((req, res) => {
    req.resume();
    const answer = req.method === 'POST' ? create : title ? { status: 200, body: title } : { status: 500, body: {} };
    res.writeHead(answer.status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(answer.body));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  mocks.seerrUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => { server.close(); });
beforeEach(() => {
  mocks.rows = [];
  mocks.held.clear();
  mocks.listFails = false;
  mocks.notify.mockClear();
  create = { status: 201, body: { id: 50, status: 2 } };
  title = null;
});

const wait = (name: string, asked: Partial<Row> = {}) => {
  rows().push({
    id: `${name}-${rows().length}`, userId: name, user: { displayName: name }, mediaType: 'movie', tmdbId: 603, title: 'The Matrix', is4k: false, seasons: null,
    serverId: null, profileId: null, rootFolder: null, languageProfileId: null, tags: null, seerrUserId: '7', ...asked,
  });
};
const series = (seasons: number[] | null): Partial<Row> => ({ mediaType: 'tv', tmdbId: 1399, title: 'Show', seasons });
const took = (...seasons: number[]) => { create = { status: 201, body: { id: 50, status: 2, seasons: seasons.map((seasonNumber) => ({ seasonNumber })) } }; };
const approveFirst = (body: Record<string, unknown> = {}) => approve(
  new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify(body) }),
  { params: Promise.resolve({ id: rows()[0].id }) },
);
const told = () => mocks.notify.mock.calls.map(([event]) => [event.eventType, event.ownerUserId, event.userIds.join()]);
const waiting = () => rows().map((row) => row.userId);
const yes = (name: string) => ['requestApproved', name, name];

describe('approving a request', () => {
  it('settles the others for the same title and tells each of those members', async () => {
    wait('anna');
    wait('ben');
    wait('cleo');
    expect((await approveFirst()).status).toBe(200);
    expect(waiting()).toEqual([]);
    expect(told()).toEqual([yes('anna'), yes('ben'), yes('cleo')]);
    expect(mocks.notify.mock.calls[1][0].body).toBe("ben's request for The Matrix was approved");
  });

  it('says so when the request was for 4K', async () => {
    wait('anna', { is4k: true });
    await approveFirst();
    expect(mocks.notify.mock.calls[0][0].body).toBe("anna's request for The Matrix in 4K was approved");
  });

  it('leaves another title, the 4K one and a series with the same number waiting', async () => {
    wait('anna');
    wait('other', { tmdbId: 604 });
    wait('uhd', { is4k: true });
    wait('tv', { mediaType: 'tv' });
    await approveFirst();
    expect(waiting()).toEqual(['other', 'uhd', 'tv']);
    expect(told()).toEqual([yes('anna')]);
  });

  it('settles a series request only when every season it asks for was approved', async () => {
    took(1, 2);
    wait('anna', series([1, 2]));
    wait('less', series([2]));
    wait('same', series([1, 2]));
    wait('more', series([2, 3]));
    wait('all', series(null));
    await approveFirst();
    expect(waiting()).toEqual(['more', 'all']);
    expect(told()).toEqual([yes('anna'), yes('less'), yes('same')]);
  });

  it('goes by what the approver chose, not by what the member asked', async () => {
    took(1);
    wait('anna', series([1, 2]));
    wait('ben', series([1, 2]));
    await approveFirst({ seasons: [1] });
    expect(waiting()).toEqual(['ben']);
  });

  it('settles every request for a series approved whole', async () => {
    took(1, 2, 3);
    wait('anna', series(null));
    wait('ben', series(null));
    wait('cleo', series([2, 3]));
    await approveFirst();
    expect(waiting()).toEqual([]);
  });

  it('tells a member once who asked twice, for other seasons each time', async () => {
    took(1, 2);
    wait('anna', series([1]));
    wait('anna', series([2]));
    wait('ben', series([1]));
    wait('ben', series([2]));
    await approveFirst({ seasons: [1, 2] });
    expect(waiting()).toEqual([]);
    expect(told()).toEqual([yes('anna'), yes('ben')]);
  });

  it('leaves one that is being answered at that moment to that answer', async () => {
    wait('anna');
    wait('ben');
    mocks.held.add(rows()[1].id);
    await approveFirst();
    expect(told()).toEqual([yes('anna')]);
  });

  it('stands when the others cannot be settled', async () => {
    wait('anna');
    wait('ben');
    mocks.listFails = true;
    expect((await approveFirst()).status).toBe(200);
    expect(waiting()).toEqual(['ben']);
    expect(told()).toEqual([yes('anna')]);
  });

  it('settles those in Helprr too when the request approved is one in Seerr', async () => {
    create = { status: 200, body: { id: 9, status: 2, type: 'tv', is4k: false, media: { tmdbId: 1399 }, seasons: [{ seasonNumber: 1 }] } };
    wait('ben', series([1]));
    wait('cleo', series([1, 2]));
    const res = await approveInSeerr(new NextRequest('http://localhost/x', { method: 'POST' }), { params: Promise.resolve({ id: '9' }) });
    expect(res.status).toBe(200);
    expect(waiting()).toEqual(['cleo']);
    expect(told()).toEqual([yes('ben')]);
  });
});

describe('approving a request for a title Seerr already has', () => {
  const duplicate = { status: 409, body: { message: 'Request for this media already exists.' } };
  const noSeasons = { status: 202, body: { message: 'No seasons available to request' } };
  const request = (status: number, seasons: number[] = [], is4k = false) => ({ status, is4k, seasons: seasons.map((seasonNumber) => ({ seasonNumber })) });

  it.each([
    ['approved', { status: 3, requests: [request(2)] }],
    ['available', { status: 5, requests: [request(5)] }],
  ])('settles it, and the others, when it is %s there', async (_what, mediaInfo) => {
    create = duplicate;
    title = { mediaInfo };
    wait('anna');
    wait('ben');
    expect((await approveFirst()).status).toBe(200);
    expect(waiting()).toEqual([]);
    expect(told()).toEqual([yes('anna'), yes('ben')]);
  });

  it.each([
    ['still waits for approval there', { mediaInfo: { status: 2, requests: [request(1)] } }],
    // Seerr leaves the title "processing" when it could not send it to Radarr.
    ['failed there', { mediaInfo: { status: 3, requests: [request(4)] } }],
    ['is approved in 4K only', { mediaInfo: { status: 2, status4k: 3, requests: [request(1), request(2, [], true)] } }],
    ['cannot be looked up', null],
  ])('keeps it, with the reason Seerr gave, when it %s', async (_what, state) => {
    create = duplicate;
    title = state;
    wait('anna');
    const res = await approveFirst();
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe('Request for this media already exists.');
    expect(waiting()).toEqual(['anna']);
    expect(told()).toEqual([]);
  });

  // Seasons 1 to 3, the specials, and a fourth season without episodes, which "all" leaves out.
  const show = (mediaInfo: unknown) => ({ seasons: [0, 1, 2, 3, 4].map((seasonNumber) => ({ seasonNumber, episodeCount: seasonNumber === 4 ? 0 : 8 })), mediaInfo });

  it('settles a series when each season is approved, available or already in Sonarr', async () => {
    create = noSeasons;
    title = show({ status: 4, seasons: [{ seasonNumber: 1, status: 5 }, { seasonNumber: 2, status: 3 }, { seasonNumber: 3, status: 2 }], requests: [request(2, [3])] });
    wait('anna', series(null));
    wait('ben', series([2, 3]));
    wait('cleo', series(null));
    wait('dora', series([3, 4]));
    expect((await approveFirst()).status).toBe(200);
    expect(waiting()).toEqual(['dora']);
    expect(told()).toEqual([yes('anna'), yes('ben'), yes('cleo')]);
  });

  it('does not say approved for a season that still waits in Seerr, or failed there', async () => {
    create = noSeasons;
    for (const [status, season] of [[1, 3], [4, 3], [1, 4], [4, 4]]) {
      mocks.rows = [];
      title = show({ status: 4, seasons: [{ seasonNumber: 1, status: 5 }, { seasonNumber: 2, status: season }], requests: [request(status, [2])] });
      wait('anna', series([1, 2]));
      const res = await approveFirst();
      expect(res.status).toBe(409);
      expect((await res.json()).error).toBe('No seasons available to request');
      expect(waiting()).toEqual(['anna']);
    }
    expect(told()).toEqual([]);
  });
});
