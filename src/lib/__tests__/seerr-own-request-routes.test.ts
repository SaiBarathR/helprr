import { expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({ user: {} as Record<string, unknown> }));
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
vi.mock('@/lib/db', () => ({ prisma: {} }));
vi.mock('@/lib/notification-service', () => ({ notifyEvent: vi.fn() }));
vi.mock('@/lib/recommendations/events', () => ({ recordRequestEvent: vi.fn() }));
vi.mock('@/lib/watchlist-library-lookup', () => ({ getLibraryLookups: async () => null }));
vi.mock('@/lib/api-logger', () => ({ withApiLogging: (fn: unknown) => fn }));
vi.mock('@/lib/service-helpers', () => ({ getSeerrClient: async () => ({ getRequest: async () => RECORD, getUserRequests: async () => PAGE, listRequests: async () => PAGE, createRequest: async () => RECORD, getMediaDetail: async () => null }) }));

import { GET as one } from '@/app/api/seerr/requests/[id]/route';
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
