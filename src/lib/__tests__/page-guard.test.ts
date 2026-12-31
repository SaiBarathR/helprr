import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ user: vi.fn() }));
vi.mock('@/lib/auth', () => ({ getCurrentUser: mocks.user }));
vi.mock('@/lib/permissions', () => ({ can: (user: { caps: string[] }, cap: string) => user.caps.includes(cap) }));
vi.mock('next/navigation', () => ({
  notFound: () => { throw new Error('not found'); },
  redirect: (to: string) => { throw new Error(`redirect ${to}`); },
}));

import { assertPageAdmin, assertPageAnyCapability, assertPageCapability } from '@/lib/page-guard';

const guards = {
  'one capability': () => assertPageCapability('movies.view'),
  'any capability': () => assertPageAnyCapability(['series.view', 'movies.view']),
  'admin only': () => assertPageAdmin(),
};

beforeEach(() => vi.clearAllMocks());

describe.each(Object.entries(guards))('page guard: %s', (_name, guard) => {
  it('sends someone whose session has ended to sign in', async () => {
    mocks.user.mockResolvedValue(null);
    await expect(guard()).rejects.toThrow('redirect /login');
  });

  it('shows not found to someone signed in without access', async () => {
    mocks.user.mockResolvedValue({ role: 'member', caps: [] });
    await expect(guard()).rejects.toThrow('not found');
  });

  it('lets someone with access through', async () => {
    mocks.user.mockResolvedValue({ role: 'admin', caps: ['movies.view'] });
    await expect(guard()).resolves.toBeUndefined();
  });
});
