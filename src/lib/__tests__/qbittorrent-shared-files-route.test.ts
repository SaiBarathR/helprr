import { NextRequest, NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ requireAll: vi.fn(), named: vi.fn(), first: { getTorrents: vi.fn(), getTorrentFiles: vi.fn() }, second: { getTorrents: vi.fn(), getTorrentFiles: vi.fn() } }));
vi.mock('@/lib/auth', () => ({ requireUserAllCapabilities: mocks.requireAll }));
vi.mock('@/lib/service-helpers', () => ({
  getQBittorrentClient: mocks.named,
  getQBittorrentClients: async () => [{ client: mocks.first }, { client: mocks.second }],
}));
vi.mock('@/lib/api-logger', () => ({ withApiLogging: (handler: unknown) => handler }));

import { POST } from '@/app/api/qbittorrent/shared-files/route';

const [A, B] = ['a'.repeat(40), 'b'.repeat(40)];
const ask = (body: unknown, query = '') => POST(new NextRequest(`http://localhost/api/qbittorrent/shared-files${query}`, { method: 'POST', body: JSON.stringify(body) }));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireAll.mockResolvedValue({ ok: true, user: { id: 'u1' } });
  mocks.named.mockResolvedValue(mocks.first);
  mocks.first.getTorrents.mockResolvedValue([]);
  mocks.second.getTorrents.mockResolvedValue([A, B].map((hash) => ({ hash, name: hash === A ? 'Mine' : 'Other', save_path: '/d', content_path: '/d/M' })));
  mocks.second.getTorrentFiles.mockResolvedValue([{ name: 'M/m.mkv' }]);
});

describe('POST /api/qbittorrent/shared-files', () => {
  it('needs both to see and to delete torrents', async () => {
    mocks.requireAll.mockResolvedValue({ ok: false, response: NextResponse.json({}, { status: 403 }) });
    expect((await ask({ hashes: [A] })).status).toBe(403);
    expect(mocks.requireAll).toHaveBeenCalledWith(['torrents.view', 'torrents.delete']);
    expect(mocks.named).not.toHaveBeenCalled();
  });

  it('refuses anything but torrent hashes', async () => {
    for (const body of [null, {}, { hashes: [] }, { hashes: ['all'] }, { hashes: [A, 5] }]) expect((await ask(body)).status).toBe(400);
  });

  it('looks in the one qBittorrent, or in every one for "all"', async () => {
    // Not in that one: no names, and not an all-clear either.
    await expect((await ask({ hashes: [A] })).json()).resolves.toEqual({ names: [], complete: false });
    expect(mocks.second.getTorrents).not.toHaveBeenCalled();
    await expect((await ask({ hashes: [A] }, '?instanceId=all')).json()).resolves.toEqual({ names: ['Other'], complete: true });
  });

  it('does not let one that hangs hide what another found', async () => {
    vi.useFakeTimers();
    try {
      mocks.first.getTorrents.mockReturnValue(new Promise(() => {}));
      const answer = ask({ hashes: [A] }, '?instanceId=all');
      await vi.advanceTimersByTimeAsync(8_000);
      await expect((await answer).json()).resolves.toEqual({ names: ['Other'], complete: false });
    } finally {
      vi.useRealTimers();
    }
  });

  it('gives the names it has, marked incomplete, when one qBittorrent does not answer, and fails when none does', async () => {
    mocks.first.getTorrents.mockRejectedValue(new Error('offline'));
    await expect((await ask({ hashes: [A] }, '?instanceId=all')).json()).resolves.toEqual({ names: ['Other'], complete: false });
    mocks.second.getTorrents.mockRejectedValue(new Error('offline'));
    expect((await ask({ hashes: [A] }, '?instanceId=all')).ok).toBe(false);
  });
});
