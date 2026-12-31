import { expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({ user: {} as Record<string, unknown>, sent: vi.fn() }));
const RECORD = {
  id: 40, status: 2, type: 'movie', rootFolder: null,
  media: {
    id: 3, tmdbId: 9, status: 3, jellyfinMediaId: 'jf9',
    serviceUrl: 'http://radarr.internal:7878/movie/9', serviceUrl4k: 'http://radarr4k.internal:7878/movie/9',
    mediaUrl: 'http://jellyfin.internal:8096/web/#/details?id=jf9',
    // What Seerr loads with the title when it answers a new request.
    requests: [{ id: 12, requestedBy: { id: 23, email: 'other@example.test' }, modifiedBy: { id: 1, email: 'admin@example.test' } }],
  },
  requestedBy: { id: 22, email: 'member@example.test', displayName: 'Member' },
  modifiedBy: { id: 1, email: 'admin@example.test', displayName: 'Admin' },
};
const PAGE = { pageInfo: { pages: 1, pageSize: 20, results: 1, page: 1 }, results: [RECORD] };

vi.mock('@/lib/auth', () => ({ requireUserCapability: async () => ({ ok: true, user: mocks.user }) }));
vi.mock('@/lib/db', () => {
  const pendingRequest = {
    findUnique: async () => ({ id: 'p1', mediaType: 'movie', tmdbId: 9, is4k: false, title: 'Film', userId: null, seerrUserId: '22', serverId: null, profileId: null, rootFolder: null, languageProfileId: null, tags: null, seasons: null }),
    delete: async () => ({}),
  };
  return { prisma: {
    pendingRequest,
    $transaction: async (run: (tx: unknown) => unknown) => run({ $queryRaw: async () => [{}], pendingRequest }),
  } };
});
vi.mock('@/lib/notification-service', () => ({ notifyEvent: vi.fn() }));
vi.mock('@/lib/recommendations/events', () => ({ recordRequestEvent: vi.fn() }));
vi.mock('@/lib/watchlist-library-lookup', () => ({ getLibraryLookups: async () => null }));
vi.mock('@/lib/seerr-helpers', () => ({ CHOICES_UNCHECKED: '', findUnofferedChoices: async () => ({}), getCachedSeerrMediaDetail: async () => null }));
vi.mock('@/lib/api-logger', () => ({ withApiLogging: (fn: unknown) => fn }));
vi.mock('@/lib/service-helpers', () => ({ getSeerrClient: async () => ({ getRequest: async () => RECORD, getUserRequests: async () => PAGE, listRequests: async () => PAGE, createRequest: async (body: unknown) => { mocks.sent(body); return RECORD; },
  updateRequest: async (_id: number, body: unknown) => { mocks.sent(body); return RECORD; },
  approveRequest: async () => RECORD, declineRequest: async () => RECORD, retryRequest: async () => RECORD, getMediaDetail: async () => null }) }));

import { POST as approvePending } from '@/app/api/seerr/pending-requests/[id]/approve/route';
import { POST as approve } from '@/app/api/seerr/requests/[id]/approve/route';
import { POST as decline } from '@/app/api/seerr/requests/[id]/decline/route';
import { POST as retry } from '@/app/api/seerr/requests/[id]/retry/route';
import { GET as one, PUT as edit } from '@/app/api/seerr/requests/[id]/route';
import { GET as all, POST as create } from '@/app/api/seerr/requests/route';
import { GET as list } from '@/app/api/seerr/users/[id]/requests/route';

const read = async (user: Record<string, unknown>) => {
  mocks.user = user;
  const request = new NextRequest('http://helprr.test/api/seerr');
  return [
    await (await one(request, { params: Promise.resolve({ id: '40' }) })).json(),
    await (await list(request, { params: Promise.resolve({ id: '22' }) })).json(),
  ];
};

it('leaves the admin who changed a request and the service address out for the member who made it', async () => {
  const shown = {
    id: 40, status: 2, type: 'movie', rootFolder: null,
    media: { id: 3, tmdbId: 9, status: 3, jellyfinMediaId: 'jf9' }, requestedBy: RECORD.requestedBy,
  };
  expect(await read({ id: 'm1', role: 'member', seerrUserId: '22' })).toEqual([shown, { ...PAGE, results: [shown] }]);
  expect(await read({ id: 'a1', role: 'admin' })).toEqual([RECORD, PAGE]);
});

it('leaves them out of the request list and of the answer to a new request too', async () => {
  const seen = async (user: Record<string, unknown>) => {
    mocks.user = user;
    const listed = await all(new NextRequest('http://helprr.test/api/seerr/requests'));
    const created = await create(new NextRequest('http://helprr.test/api/seerr/requests', {
      method: 'POST', body: JSON.stringify({ mediaType: 'movie', tmdbId: 9 }),
    }));
    return [(await listed.json()).results[0], (await created.json()).request];
  };
  const member = { id: 'm1', role: 'member', template: 'member', permissions: { 'requests.autoApprove': true }, seerrUserId: '22' };
  for (const request of await seen(member)) {
    expect(request.id).toBe(40);
    expect(JSON.stringify(request)).not.toMatch(/admin@example|other@example|internal/);
  }
  for (const request of await seen({ id: 'a1', role: 'admin' })) expect(request).toMatchObject(RECORD);
});

it.each([
  ['edit', edit], ['approve', approve], ['decline', decline], ['retry', retry], ['approve a parked request', approvePending],
] as const)('leaves them out for a member who may %s, keeping the choices they made', async (name, handler) => {
  const act = async (user: Record<string, unknown>) => {
    mocks.user = user;
    mocks.sent.mockClear();
    const res = await handler(new NextRequest('http://helprr.test/api/seerr', {
      method: 'POST', body: JSON.stringify({ mediaType: 'movie', profileId: 7, rootFolder: '/films', serverId: 2 }),
    }), { params: Promise.resolve({ id: '40' }) });
    expect(res.status).toBe(200);
    if (name !== 'decline' && name !== 'retry') {
      expect(mocks.sent).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ profileId: 7, rootFolder: '/films', serverId: 2 }));
    }
    const body = await res.json();
    return body.request ?? body;
  };
  const shown = await act({ id: 'm1', role: 'member', template: 'member', permissions: { 'requests.approve': true }, seerrUserId: '22' });
  expect(shown).toMatchObject({ id: 40, status: 2, media: { tmdbId: 9, status: 3 } });
  expect(JSON.stringify(shown)).not.toMatch(/admin@example|other@example|internal/);
  expect(await act({ id: 'a1', role: 'admin' })).toEqual(RECORD);
});
