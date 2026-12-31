import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock('@/lib/auth', () => ({ requireUserCapability: async () => ({ ok: true, user: { id: 'admin', role: 'admin' } }) }));
vi.mock('@/lib/api-logger', () => ({ withApiLogging: (fn: unknown) => fn }));
vi.mock('@/lib/service-helpers', () => ({ getJellyfinClient: async () => ({ submitCustomQuery: mocks.query }) }));

import { GET } from '@/app/api/jellyfin/playback/custom-history/route';

const history = (type: string) => GET(new NextRequest(
  `http://helprr.test/api/jellyfin/playback/custom-history?${new URLSearchParams({ from: '2026-12-01', to: '2026-12-31', type })}`,
));

beforeEach(() => {
  mocks.query.mockReset().mockResolvedValue({ results: [] });
});

describe('GET /api/jellyfin/playback/custom-history', () => {
  // The type list on the page is the plugin's own, so every type in it must work.
  it.each(['Movie', 'TvChannel', 'Video', 'Trailer'])('filters by %s', async (type) => {
    expect((await history(type)).status).toBe(200);
    expect(mocks.query.mock.calls[0][0]).toContain(`ItemType = '${type}'`);
  });

  it.each(["Movie' OR '1'='1", 'Movie;', 'a'.repeat(41)])('refuses %s', async (type) => {
    expect((await history(type)).status).toBe(400);
    expect(mocks.query).not.toHaveBeenCalled();
  });
});
