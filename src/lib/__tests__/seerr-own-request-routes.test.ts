import { expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({ user: {} as Record<string, unknown> }));
const RECORD = {
  id: 40, status: 2, type: 'movie', rootFolder: null,
  media: { id: 3, tmdbId: 9, status: 3, serviceUrl: 'http://radarr.internal:7878/movie/9', serviceUrl4k: 'http://radarr4k.internal:7878/movie/9' },
  requestedBy: { id: 22, email: 'member@example.test', displayName: 'Member' },
  modifiedBy: { id: 1, email: 'admin@example.test', displayName: 'Admin' },
};
const PAGE = { pageInfo: { pages: 1, pageSize: 20, results: 1, page: 1 }, results: [RECORD] };

vi.mock('@/lib/auth', () => ({ requireUserCapability: async () => ({ ok: true, user: mocks.user }) }));
vi.mock('@/lib/api-logger', () => ({ withApiLogging: (fn: unknown) => fn }));
vi.mock('@/lib/service-helpers', () => ({ getSeerrClient: async () => ({ getRequest: async () => RECORD, getUserRequests: async () => PAGE }) }));

import { GET as one } from '@/app/api/seerr/requests/[id]/route';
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
    media: { id: 3, tmdbId: 9, status: 3 }, requestedBy: RECORD.requestedBy,
  };
  expect(await read({ id: 'm1', role: 'member', seerrUserId: '22' })).toEqual([shown, { ...PAGE, results: [shown] }]);
  expect(await read({ id: 'a1', role: 'admin' })).toEqual([RECORD, PAGE]);
});
