import { afterEach, expect, it, vi } from 'vitest';
import { deleteFiles, deleteMessage } from './delete-files';
import type { CreatorPlatform } from './platform';

const twitch = { api: '/api/twitch' } as CreatorPlatform;

afterEach(() => vi.unstubAllGlobals());

it('says you are offline when nothing reached the server', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
  vi.stubGlobal('navigator', { onLine: false });
  expect(deleteMessage(await deleteFiles(twitch, ['a', 'b']))).toEqual({ ok: false, text: "You're offline" });
});

it('still says what was done when the connection went part of the way', () => {
  expect(deleteMessage({ queued: 100, busy: 0, failed: 20, offline: true }).text).toBe("Deleting 100. 20 could not be deleted. You're offline");
});

it('says only that it failed when the server refused', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 500 })));
  expect(deleteMessage(await deleteFiles(twitch, ['a', 'b'])).text).toBe('2 could not be deleted');
});
