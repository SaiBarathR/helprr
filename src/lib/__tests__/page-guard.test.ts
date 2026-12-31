import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ user: vi.fn() }));
vi.mock('@/lib/auth', () => ({ getCurrentUser: mocks.user }));
vi.mock('@/lib/permissions', () => ({ can: (user: { caps: string[] }, cap: string) => user.caps.includes(cap) }));
vi.mock('next/navigation', () => ({
  notFound: () => { throw new Error('not found'); },
  redirect: (to: string) => { throw new Error(`redirect ${to}`); },
}));

vi.mock('next/headers', () => ({ headers: async () => new Headers({ 'x-helprr-page-path': '/movies/5?tab=files' }) }));

import { assertPageAdmin, assertPageAnyCapability, assertPageCapability } from '@/lib/page-guard';

const guards = {
  'one capability': () => assertPageCapability('movies.view'),
  'any capability': () => assertPageAnyCapability(['series.view', 'movies.view']),
  'admin only': () => assertPageAdmin(),
};

beforeEach(() => vi.clearAllMocks());

describe.each(Object.entries(guards))('page guard: %s', (_name, guard) => {
  it('sends someone whose session has ended to sign in, and back here after it', async () => {
    mocks.user.mockResolvedValue(null);
    await expect(guard()).rejects.toThrow('redirect /login?next=%2Fmovies%2F5%3Ftab%3Dfiles');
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
