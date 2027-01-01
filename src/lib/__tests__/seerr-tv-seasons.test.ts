import { describe, expect, it, vi } from 'vitest';
import { SeerrClient } from '@/lib/seerr-client';

describe('SeerrClient.getTvSeasons', () => {
  it('gives the status of the version that is asked for', async () => {
    const client = new SeerrClient('http://seerr', 'key');
    vi.spyOn(client as unknown as { get: () => Promise<unknown> }, 'get').mockResolvedValue({
      seasons: [{ seasonNumber: 0 }, { seasonNumber: 1, episodeCount: 10 }, { seasonNumber: 2, episodeCount: 8 }],
      mediaInfo: { seasons: [{ seasonNumber: 1, status: 5, status4k: 2 }, { seasonNumber: 2, status: 5 }] },
    });
    expect((await client.getTvSeasons(1399)).map((s) => s.status)).toEqual([5, 5]);
    expect((await client.getTvSeasons(1399, true)).map((s) => s.status)).toEqual([2, null]);
  });
});
