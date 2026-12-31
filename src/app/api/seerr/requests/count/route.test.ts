import { expect, it, vi } from 'vitest';

vi.mock('@/lib/auth', () => ({ requireUserCapability: async () => ({ ok: true, user: { id: 'admin' } }) }));
vi.mock('@/lib/api-logger', () => ({ withApiLogging: (handler: unknown) => handler }));
vi.mock('@/lib/service-helpers', () => ({ getSeerrClient: async () => ({ getRequestCount: async () => ({ total: 5, pending: 1, approved: 4 }) }) }));
vi.mock('@/lib/db', () => ({ prisma: { pendingRequest: { count: async () => 2 } } }));

import { GET } from './route';

it('counts the requests waiting in Helprr with the ones waiting in Seerr', async () => {
  expect(await (await GET()).json()).toEqual({ total: 5, pending: 3, approved: 4 });
});
