import { beforeEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({ getLyrics: vi.fn(), getItem: vi.fn() }));
vi.mock('@/lib/auth', () => ({ requireUserCapability: async () => ({ ok: true, user: { id: 'u1' } }) }));
vi.mock('@/lib/api-logger', () => ({ withApiLogging: (handler: unknown) => handler }));
vi.mock('@/lib/service-helpers', () => ({
  getJellyfinClientForUser: async () => mocks,
  JellyfinNotLinkedError: class extends Error {},
}));

import { GET } from './route';

const LYRICS = { Lyrics: [{ Text: 'line', Start: 0 }] };
const NOT_FOUND = Object.assign(new Error('404'), { isAxiosError: true, response: { status: 404 } });
const get = async () => (await GET(new NextRequest('http://helprr.test/api/jellyfin/catalog/lyrics?itemId=abc123'))).json();

beforeEach(() => {
  mocks.getLyrics.mockResolvedValue(LYRICS);
  mocks.getItem.mockResolvedValue({ Id: 'abc123' });
});

it('gives the lyrics of a song the user can see', async () => {
  expect(await get()).toEqual({ linked: true, lyrics: LYRICS });
  expect(mocks.getItem).toHaveBeenCalledWith('abc123', '');
});

it('gives none for a song in a library hidden from the user', async () => {
  mocks.getItem.mockRejectedValue(NOT_FOUND);
  expect(await get()).toEqual({ linked: true, lyrics: null });
});

it('gives none for a song without lyrics', async () => {
  mocks.getLyrics.mockRejectedValue(NOT_FOUND);
  expect(await get()).toEqual({ linked: true, lyrics: null });
});
