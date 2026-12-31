import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ require: vi.fn(), remove: vi.fn(), mark: vi.fn(), read: vi.fn() }));
vi.mock('@/lib/auth', () => ({ requireUserCapability: mocks.require }));
vi.mock('@/lib/api-logger', () => ({ withApiLogging: <T,>(handler: T) => handler }));
vi.mock('@/lib/archive/files-delete', () => ({ deleteFilesResponse: mocks.remove }));
vi.mock('@/lib/archive/video-state', () => ({ markVideosResponse: mocks.mark, videoStatesResponse: mocks.read }));

import { POST as deleteTwitch } from './route';
import { POST as deleteYoutube } from '@/app/api/youtube/files/delete/route';
import { GET as readTwitch, POST as markTwitch } from '@/app/api/twitch/videos/state/route';
import { GET as readYoutube, POST as markYoutube } from '@/app/api/youtube/videos/state/route';

const request = () => new NextRequest('http://test/x', { method: 'POST', body: '{}' });
const user = { id: 'u', username: 'sai' };

// What each batch route needs, and the platform it hands on.
describe.each([
  ['delete Twitch files', deleteTwitch, 'twitch.manage', mocks.remove, 'TWITCH'],
  ['delete YouTube files', deleteYoutube, 'youtube.manage', mocks.remove, 'YOUTUBE'],
  ['mark Twitch videos', markTwitch, 'twitch.view', mocks.mark, 'TWITCH'],
  ['mark YouTube videos', markYoutube, 'youtube.view', mocks.mark, 'YOUTUBE'],
  ['read Twitch states', readTwitch, 'twitch.view', mocks.read, 'TWITCH'],
  ['read YouTube states', readYoutube, 'youtube.view', mocks.read, 'YOUTUBE'],
] as const)('%s', (_name, route, capability, work, platform) => {
  beforeEach(() => vi.resetAllMocks());

  it('does nothing without its permission', async () => {
    mocks.require.mockResolvedValue({ ok: false, response: new Response(null, { status: 403 }) });
    expect((await route(request())).status).toBe(403);
    expect(mocks.require).toHaveBeenCalledWith(capability);
    expect(work).not.toHaveBeenCalled();
  });

  it('names its own platform', async () => {
    mocks.require.mockResolvedValue({ ok: true, user });
    work.mockResolvedValue(new Response(null));
    await route(request());
    expect(work).toHaveBeenCalledWith(expect.anything(), user, platform);
  });
});
