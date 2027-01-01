import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

type Row = Record<string, unknown> & { id: string };

const mocks = vi.hoisted(() => ({
  rows: [] as unknown[],
  seerrUrl: '',
  notify: vi.fn<(event: { body: string; userIds?: string[] }) => Promise<number>>(async () => 1),
  user: { id: 'member-1', role: 'member', template: 'member', permissions: {}, seerrUserId: '7', displayName: 'Sam' },
}));
const rows = mocks.rows as Row[];

vi.mock('@/lib/auth', () => ({
  requireUserCapability: async () => ({ ok: true, user: mocks.user }),
  requireUser: async () => ({ ok: true, user: mocks.user }),
}));
vi.mock('@/lib/api-logger', () => ({ withApiLogging: (handler: unknown) => handler }));
vi.mock('@/lib/logger', () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
const redisSet = vi.hoisted(() => vi.fn());
vi.mock('@/lib/redis', () => ({ getRedisClient: async () => ({ set: redisSet }) }));
vi.mock('@/lib/notification-service', () => ({ notifyEvent: mocks.notify }));
vi.mock('@/lib/service-helpers', async () => {
  const { SeerrClient } = await import('@/lib/seerr-client');
  return {
    getSeerrClient: async () => new SeerrClient(mocks.seerrUrl, 'key'),
    getTMDBClient: async () => { throw new Error('TMDB not configured'); },
  };
});
vi.mock('@/lib/recommendations/events', () => ({ recordRequestEvent: vi.fn() }));
vi.mock('@/lib/user-quota', () => ({ takeUserQuota: async () => true }));
vi.mock('@/lib/db', () => {
  const pendingRequest = {
    findMany: async () => [],
    findUnique: async ({ where }: { where: { id: string } }) => rows.find((row) => row.id === where.id) ?? null,
    delete: async ({ where }: { where: { id: string } }) => { rows.splice(rows.findIndex((row) => row.id === where.id), 1); },
    create: async ({ data }: { data: Record<string, unknown> }) => {
      rows.push({ ...data, id: 'pending-1' });
      return { id: 'pending-1' };
    },
  };
  return {
    prisma: {
      pendingRequest,
      $transaction: async (run: (tx: unknown) => unknown) => run({ $executeRaw: vi.fn(), $queryRaw: async () => rows, pendingRequest }),
      $executeRaw: async () => rows.splice(0).length,
      user: { findMany: async () => [{ id: 'admin-1' }] },
    },
  };
});

import { POST as park } from '@/app/api/seerr/requests/route';
import { POST as approve } from '@/app/api/seerr/pending-requests/[id]/approve/route';
import { DELETE as decline } from '@/app/api/seerr/pending-requests/[id]/route';
import { POST as approveInSeerr } from '@/app/api/seerr/requests/[id]/approve/route';
import { PUT as editInSeerr } from '@/app/api/seerr/requests/[id]/route';
import { GET as serviceOptions } from '@/app/api/seerr/service/[service]/route';

// A Seerr with an HD and a 4K Radarr, a second HD one, and one Sonarr.
const hd = { id: 0, name: 'HD', is4k: false, isDefault: true, activeProfileId: 4, activeDirectory: '/movies', activeTags: [1] };
const uhd = { id: 1, name: 'UHD', is4k: true, isDefault: true, activeProfileId: 5, activeDirectory: '/movies-4k', activeTags: [] };
const kids = { id: 2, name: 'Kids', is4k: false, isDefault: false, activeProfileId: 4, activeDirectory: '/kids', activeTags: [] };
const sonarr = { id: 0, name: 'TV', is4k: false, isDefault: true, activeProfileId: 8, activeDirectory: '/tv', activeTags: [] };
const options = (profiles: number[], folders: string[], tags: number[] = []) => ({
  profiles: profiles.map((id) => ({ id, name: `Profile ${id}` })),
  rootFolders: folders.map((path, id) => ({ id, path })),
  tags: tags.map((id) => ({ id, label: `tag-${id}` })),
});
let seerr: Record<string, unknown>;
let created: Array<Record<string, unknown>>;
let edited: Array<Record<string, unknown>>;
let createdStatus = 2;
let asked: string[];
let server: Server;

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const path = req.url!.replace('/api/v1', '').split('?')[0];
    let text = '';
    for await (const chunk of req) text += chunk;
    if (req.method === 'POST' && path === '/request') created.push(JSON.parse(text));
    else if (req.method === 'PUT') edited.push(JSON.parse(text));
    else asked.push(path);
    const answer = req.method !== 'GET' ? { id: 50, status: createdStatus } : seerr[path];
    res.writeHead(answer ? 200 : 500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(answer ?? { message: 'Unable to reach Radarr' }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  mocks.seerrUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => { server.close(); });

beforeEach(() => {
  rows.length = 0;
  created = [];
  edited = [];
  asked = [];
  mocks.notify.mockClear();
  seerr = {
    '/movie/603': { id: 603, title: 'The Matrix' },
    '/tv/1399': { id: 1399, name: 'Game of Thrones' },
    '/service/radarr': [hd, uhd, kids],
    '/service/radarr/0': options([4, 6], ['/movies', '/movies-kids'], [1, 2]),
    '/service/radarr/1': options([5], ['/movies-4k']),
    '/service/radarr/2': options([4], ['/kids']),
    '/service/sonarr': [sonarr],
    '/service/sonarr/0': { ...options([8], ['/tv']), languageProfiles: [{ id: 3, name: 'English' }] },
  };
});

const post = (body: Record<string, unknown>) => park(new NextRequest('http://localhost/api/seerr/requests', {
  method: 'POST',
  body: JSON.stringify({ mediaType: 'movie', tmdbId: 603, ...body }),
}));
/** Approves the row as the sheet does (a body), or as the notification button does (none). */
const approveRow = (body?: Record<string, unknown>) => approve(
  new NextRequest('http://localhost/api/seerr/pending-requests/pending-1/approve', {
    method: 'POST',
    ...(body ? { body: JSON.stringify(body) } : {}),
  }),
  { params: Promise.resolve({ id: 'pending-1' }) },
);
const waiting = (choices: Record<string, unknown>) => {
  rows.push({
    id: 'pending-1', userId: 'member-1', mediaType: 'movie', tmdbId: 603, title: 'The Matrix', is4k: false, seasons: null,
    serverId: null, profileId: null, rootFolder: null, languageProfileId: null, tags: null, seerrUserId: '7', ...choices,
  });
};

const admin = { id: 'admin-1', role: 'admin', template: 'admin', permissions: {}, seerrUserId: '1', displayName: 'Boss' };
const asAdmin = async (act: () => Promise<Response>) => {
  const before = mocks.user;
  mocks.user = admin;
  try {
    return await act();
  } finally {
    mocks.user = before;
  }
};

describe('what a member chose for a request, on its way to Seerr', () => {
  it('never carries a made-up folder to Seerr', async () => {
    await post({ rootFolder: '/etc/made-up' });
    if (rows.length > 0) await approveRow();
    expect(created.map((request) => request.rootFolder)).not.toContain('/etc/made-up');
  });
});

// An admin's list holds everyone's notices, so "Your request" would read as the admin's own.
describe('the answer a member gets', () => {
  const bodies = () => mocks.notify.mock.calls.map(([event]) => [event.body, event.userIds]);
  it.each([
    ['approved', () => approveRow()],
    ['declined', () => decline(new NextRequest('http://localhost/x', { method: 'DELETE' }), { params: Promise.resolve({ id: 'pending-1' }) })],
  ])('says whose request was %s', async (answer, act) => {
    waiting({ user: { displayName: 'Sam' } });
    const before = mocks.user;
    mocks.user = admin;
    try {
      expect((await act()).status).toBe(200);
    } finally {
      mocks.user = before;
    }
    expect(bodies()).toEqual([[`Sam's request for The Matrix was ${answer}`, ['member-1']]]);
  });
});

describe('approving marks the request for the Seerr poll, so approvers are not told of it as new', () => {
  it.each([
    ['approved', 2, ['helprr:seerr:approved-here:50']],
    ['still pending in Seerr, which they must hear of', 1, []],
  ])('%s', async (_what, status, marked) => {
    createdStatus = status;
    redisSet.mockClear();
    waiting({});
    try {
      expect((await approveRow()).status).toBe(200);
    } finally {
      createdStatus = 2;
    }
    expect(redisSet.mock.calls.map(([key]) => key)).toEqual(marked);
  });
});

describe('parking a request', () => {
  it.each([
    ['a folder', { rootFolder: '/etc/made-up' }, 'root folder'],
    ['a profile', { serverId: 0, profileId: 99 }, 'quality profile'],
    ['a tag, among known ones', { tags: [1, 99] }, 'tag'],
    ['tags', { tags: [98, 99] }, 'tags'],
    ['a language profile Radarr has none of', { languageProfileId: 3 }, 'language profile'],
    ['a server', { serverId: 9, rootFolder: '/movies' }, 'server'],
    ['a 4K server for an HD request', { serverId: 1 }, 'server'],
    ['an HD server for a 4K request', { serverId: 0, is4k: true }, 'server'],
    ["an HD folder for a 4K request", { rootFolder: '/movies', is4k: true }, 'root folder'],
    ["another server's folder", { serverId: 2, rootFolder: '/movies' }, 'root folder'],
    ['a film folder for a series', { mediaType: 'tv', tmdbId: 1399, rootFolder: '/movies' }, 'root folder'],
    ['several at once', { profileId: 99, rootFolder: '/x', tags: [99] }, 'quality profile, root folder and tag'],
  ])('refuses %s that Seerr does not offer, and tells no admin', async (_what, choices, named) => {
    const res = await post(choices);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe(`Seerr does not offer the chosen ${named}. Choose again.`);
    expect(rows).toHaveLength(0);
    expect(mocks.notify).not.toHaveBeenCalled();
  });

  it.each([
    ["the sheet's own", { serverId: 0, profileId: 6, rootFolder: '/movies-kids', tags: [1, 2] }],
    ['a 4K request', { is4k: true, serverId: 1, profileId: 5, rootFolder: '/movies-4k', tags: [] }],
    ['another HD server', { serverId: 2, profileId: 4, rootFolder: '/kids' }],
    ['a series with a language profile', { mediaType: 'tv', tmdbId: 1399, serverId: 0, profileId: 8, rootFolder: '/tv', languageProfileId: 3 }],
  ])('takes what Seerr offers: %s', async (_what, choices) => {
    expect((await post(choices)).status).toBe(200);
    expect(rows[0]).toMatchObject(choices);
  });

  it("takes the server's own defaults even when its lists lack them, as Seerr uses them itself", async () => {
    seerr['/service/radarr/0'] = options([], []);
    expect((await post({ serverId: 0, profileId: 4, rootFolder: '/movies', tags: [1] })).status).toBe(200);
  });

  it('takes the only server there is from the sheet, though Seerr marks it 4K', async () => {
    seerr['/service/radarr'] = [uhd];
    expect((await post({ serverId: 1, profileId: 5, rootFolder: '/movies-4k', tags: [] })).status).toBe(200);
  });

  it('stores no choice while Seerr does not answer', async () => {
    delete seerr['/service/radarr/0'];
    const res = await post({ serverId: 0, profileId: 4 });
    expect(res.status).toBe(503);
    expect((await res.json()).error).toContain('could not be checked');
    expect(rows).toHaveLength(0);
  });

  it('still parks a request without choices while Seerr does not answer, as from the share sheet', async () => {
    seerr = {};
    expect((await post({})).status).toBe(200);
    expect((await post({ tags: [] })).status).toBe(200);
  });
});

describe('a request that needs no approval', () => {
  const postAs = async (user: Record<string, unknown>, choices: Record<string, unknown>) => {
    const before = mocks.user;
    mocks.user = { ...before, ...user };
    try {
      return await post(choices);
    } finally {
      mocks.user = before;
    }
  };
  const trusted = { permissions: { 'requests.autoApprove': true } };

  it.each([
    ['folder', { rootFolder: '/etc/made-up' }, 'root folder'],
    ['server', { serverId: 9, profileId: 4 }, 'server'],
    ['tag', { tags: [99] }, 'tag'],
  ])("refuses a member's %s Seerr does not offer", async (_what, choices, named) => {
    const res = await postAs(trusted, choices);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe(`Seerr does not offer the chosen ${named}. Choose again.`);
    expect(created).toEqual([]);
  });

  it('sends what Seerr offers, and nothing it cannot confirm', async () => {
    expect((await postAs(trusted, { serverId: 0, profileId: 6, rootFolder: '/movies-kids' })).status).toBe(200);
    expect(created).toEqual([expect.objectContaining({ serverId: 0, profileId: 6, rootFolder: '/movies-kids', userId: 7 })]);
    seerr = {};
    expect((await postAs(trusted, { rootFolder: '/movies' })).status).toBe(503);
    expect(created).toHaveLength(1);
    expect((await postAs(trusted, {})).status).toBe(200);
  });

  it("leaves an admin's own choices to Seerr", async () => {
    expect((await postAs({ role: 'admin' }, { serverId: 9, rootFolder: '/admin' })).status).toBe(200);
    expect(created).toEqual([expect.objectContaining({ serverId: 9, rootFolder: '/admin' })]);
    expect(asked).toEqual([]);
  });
});

describe('approving a waiting request', () => {
  it('sends a stored choice Seerr offers, from the notification button too', async () => {
    waiting({ serverId: 0, profileId: 6, rootFolder: '/movies-kids', tags: [2] });
    expect((await approveRow()).status).toBe(200);
    expect(created).toEqual([expect.objectContaining({ serverId: 0, profileId: 6, rootFolder: '/movies-kids', tags: [2], userId: 7 })]);
    expect(rows).toHaveLength(0);
  });

  it.each([
    ['folder', { rootFolder: '/etc/made-up' }, 'root folder'],
    ['profile', { profileId: 99 }, 'quality profile'],
    ['tag', { tags: [1, 99] }, 'tag'],
    ['language profile', { languageProfileId: 3 }, 'language profile'],
    ['server', { serverId: 9, profileId: 4 }, 'server'],
  ])('refuses a stored %s Seerr does not offer, with no body and with one that repeats it, and keeps the row', async (_what, choices, named) => {
    waiting(choices);
    for (const body of [undefined, {}, { ...choices, requestAs: 7 }]) {
      const res = await approveRow(body);
      expect(res.status).toBe(409);
      expect((await res.json()).error).toBe(`Seerr does not offer the ${named} chosen for this request. Choose again to approve it.`);
    }
    expect(created).toEqual([]);
    expect(rows).toHaveLength(1);
    expect(mocks.notify).not.toHaveBeenCalled();
  });

  it('takes the choice the admin makes instead, or none', async () => {
    waiting({ serverId: 9, profileId: 99, rootFolder: '/etc/made-up', languageProfileId: 3, tags: [1, 99] });
    const res = await approveRow({ serverId: 0, profileId: 6, rootFolder: null, languageProfileId: null, tags: [1] });
    expect(res.status).toBe(200);
    expect(created).toEqual([expect.objectContaining({ serverId: 0, profileId: 6, tags: [1] })]);
    expect(created[0]).not.toHaveProperty('rootFolder');
    expect(created[0]).not.toHaveProperty('languageProfileId');
  });

  it("checks what is left of the member's choices when the admin replaces some", async () => {
    waiting({ profileId: 99, rootFolder: '/etc/made-up' });
    const res = await approveRow({ profileId: 6 });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toContain('the root folder chosen');
  });

  it("checks a kept choice against the server the admin picks", async () => {
    waiting({ serverId: 0, rootFolder: '/movies-kids' });
    expect((await approveRow({ serverId: 2 })).status).toBe(409);
    expect((await approveRow({ serverId: 2, rootFolder: '/kids' })).status).toBe(200);
  });

  it("names only the member's choice when the admin's own server does not offer it", async () => {
    waiting({ serverId: 0, profileId: 6 });
    const res = await approveRow({ serverId: 2 });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toContain('the quality profile chosen');
  });

  it("takes null tags as Seerr's default and an empty list as none, not as the stored ones", async () => {
    waiting({ tags: [99] });
    expect((await approveRow({ tags: null })).status).toBe(200);
    waiting({ tags: [99] });
    expect((await approveRow({ tags: [] })).status).toBe(200);
    expect(created.map((request) => request.tags)).toEqual([undefined, []]);
  });

  it("leaves the admin's own values to Seerr, without asking for its options", async () => {
    waiting({ profileId: 6 });
    expect((await asAdmin(() => approveRow({ serverId: 5, profileId: 77, rootFolder: '/admin', tags: [55] }))).status).toBe(200);
    expect(created).toEqual([expect.objectContaining({ serverId: 5, profileId: 77, rootFolder: '/admin', tags: [55] })]);
    expect(asked).toEqual([]);
  });

  it('passes no stored choice on while Seerr does not answer, and keeps the row', async () => {
    waiting({ profileId: 6 });
    seerr = {};
    expect((await approveRow()).status).toBe(503);
    expect(created).toEqual([]);
    expect(rows).toHaveLength(1);
  });

  it('approves a request without choices as before', async () => {
    waiting({ tags: [] });
    seerr = {};
    expect((await approveRow()).status).toBe(200);
    expect(created).toHaveLength(1);
  });
});

describe("GET /api/seerr/service, the sheets' options", () => {
  const load = async (permissions: Record<string, boolean>, query = '') => {
    const before = mocks.user;
    mocks.user = { ...before, permissions };
    try {
      const res = await serviceOptions(new NextRequest(`http://localhost/api/seerr/service/radarr${query}`), { params: Promise.resolve({ service: 'radarr' }) });
      return { status: res.status, serverId: (await res.json()).serverId };
    } finally {
      mocks.user = before;
    }
  };

  it('opens to who may request or approve, and another server to approvers only', async () => {
    expect(await load({}, '?serverId=2')).toEqual({ status: 200, serverId: 0 });
    expect(await load({ 'requests.create': false }, '?serverId=2')).toMatchObject({ status: 403 });
    expect(await load({ 'requests.create': false, 'requests.approve': true }, '?serverId=2')).toEqual({ status: 200, serverId: 2 });
    expect(await load({ 'requests.approve': true }, '?serverId=1')).toEqual({ status: 200, serverId: 0 });
    expect(await load({ 'requests.approve': true }, '?serverId=1&is4k=true')).toEqual({ status: 200, serverId: 1 });
  });
});

describe('an approver who is no admin', () => {
  const send = (handler: typeof editInSeerr) => (body: Record<string, unknown>) => handler(
    new NextRequest('http://localhost/api/seerr/requests/40', { method: 'POST', body: JSON.stringify({ mediaType: 'movie', ...body }) }),
    { params: Promise.resolve({ id: '40' }) },
  );
  const ways = [['approves it with', send(approveInSeerr)], ['edits it to', send(editInSeerr)]] as const;
  const unoffered = [
    ['folder', { rootFolder: '/etc/made-up' }, 'root folder'],
    ['server', { serverId: 9, profileId: 4 }, 'server'],
    ['tag', { tags: [1, 99] }, 'tag'],
  ] as const;

  it.each(unoffered)('approves no waiting request with a %s of their own that Seerr does not offer', async (_what, choices, named) => {
    waiting({ serverId: 0, profileId: 6, tags: [1] });
    const res = await approveRow(choices);
    expect(created).toEqual([]);
    expect(res.status).toBe(409);
    expect((await res.json()).error).toContain(`the ${named} chosen`);
    expect(rows).toHaveLength(1);

    expect((await asAdmin(() => approveRow({ profileId: null, tags: null, ...choices }))).status).toBe(200);
  });

  describe.each(ways)('on a request already in Seerr, %s', (_way, act) => {
    beforeEach(() => { seerr['/request/40'] = { id: 40, type: 'movie', is4k: false, status: 1 }; });

    it.each(unoffered)('no %s Seerr does not offer', async (_what, choices, named) => {
      const res = await act(choices);
      expect(edited).toEqual([]);
      expect(res.status).toBe(400);
      expect((await res.json()).error).toBe(`Seerr does not offer the chosen ${named}. Choose again.`);
      expect(asked).not.toContain('/request/40/approve');
    });

    it('what Seerr offers, for the kind of request Seerr says it is', async () => {
      expect((await act({ serverId: 0, profileId: 6, rootFolder: '/movies-kids', tags: [1] })).status).toBe(200);
      expect(edited).toHaveLength(1);
      seerr['/request/40'] = { id: 40, type: 'movie', is4k: true, status: 1 };
      expect((await act({ rootFolder: '/movies' })).status).toBe(400);
      expect((await act({ mediaType: 'tv', rootFolder: '/tv' })).status).toBe(400);
      expect((await act({ rootFolder: '/movies-4k' })).status).toBe(200);
      expect(edited).toHaveLength(2);
    });

    it('what the request has already, though Seerr no longer offers it', async () => {
      const had = { serverId: 2, profileId: 7, rootFolder: '/old', tags: [5] };
      seerr['/request/40'] = { id: 40, type: 'movie', is4k: false, status: 1, ...had };
      expect((await act(had)).status).toBe(200);
      expect((await act({ ...had, profileId: 4, tags: [] })).status).toBe(200);
      expect(edited).toHaveLength(2);
    });

    it("what the request's own server offers, not the default one", async () => {
      seerr['/request/40'] = { id: 40, type: 'movie', is4k: false, status: 1, serverId: 2, rootFolder: '/old' };
      expect((await act({ rootFolder: '/movies' })).status).toBe(400);
      expect((await act({ rootFolder: '/kids' })).status).toBe(200);
      // Its folder there is no folder of the server it moves to.
      expect((await act({ serverId: 0 })).status).toBe(400);
      expect((await act({ serverId: 0, rootFolder: '/old' })).status).toBe(400);
      expect((await act({ serverId: 0, rootFolder: '/movies' })).status).toBe(200);
      expect(edited).toHaveLength(2);

      // Nor when Seerr stored no server for it.
      seerr['/request/40'] = { id: 40, type: 'movie', is4k: false, status: 1, serverId: null, profileId: 6, rootFolder: '/movies-kids' };
      expect((await act({ serverId: 2 })).status).toBe(400);
      expect((await act({ serverId: 2, profileId: 6, rootFolder: '/movies-kids' })).status).toBe(400);
      expect((await act({ serverId: 0, profileId: 6, rootFolder: '/movies-kids' })).status).toBe(200);
      expect(edited).toHaveLength(3);
    });

    it('a language profile of a server that is gone only where there is none to choose instead', async () => {
      const had = { serverId: 9, profileId: 8, rootFolder: '/tv', languageProfileId: 7 };
      seerr['/request/40'] = { id: 40, type: 'tv', is4k: false, status: 1, ...had };
      const moved = { mediaType: 'tv', serverId: 0, profileId: 8, rootFolder: '/tv', tags: [] };
      expect((await act({ ...moved, languageProfileId: 7 })).status).toBe(400);
      expect((await act({ ...moved, languageProfileId: 3 })).status).toBe(200);
      // Sonarr 4: the sheet has no field for it and sends none.
      seerr['/service/sonarr/0'] = options([8], ['/tv']);
      expect((await act(moved)).status).toBe(200);
      expect(edited.map((request) => request.languageProfileId)).toEqual([3, undefined]);
    });

    it("leaves an admin's own choices to Seerr", async () => {
      expect((await asAdmin(() => act({ serverId: 9, rootFolder: '/admin' }))).status).toBe(200);
      expect(edited).toEqual([expect.objectContaining({ serverId: 9, rootFolder: '/admin' })]);
    });
  });
});
