import { NextRequest } from 'next/server';
import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ getHistory: vi.fn() }));
vi.mock('@/lib/auth', () => ({ requireUserCapability: async () => ({ ok: true, user: { id: 'u', role: 'admin' } }) }));
vi.mock('@/lib/permissions', () => ({ can: (_user: unknown, cap: string) => cap === 'movies.view' }));
vi.mock('@/lib/api-logger', () => ({ withApiLogging: (handler: unknown) => handler }));
vi.mock('@/lib/app-settings', () => ({ getOrCreateAppSettings: async () => ({ timeZone: 'UTC' }) }));
vi.mock('@/lib/service-helpers', () => ({
  getSonarrClients: async () => [],
  getLidarrClients: async () => [],
  getRadarrClients: async () => [{ client: { getHistory: mocks.getHistory } }],
}));

import { GET } from './route';

const load = async () => {
  const res = await GET(new NextRequest('http://localhost/api/insights/pipeline?from=2026-12-01&to=2026-12-31'));
  return { status: res.status, body: await res.json() };
};

beforeEach(() => vi.clearAllMocks());

// The *arr apps put the download id on the record itself, never inside `data`.
it('matches a grab to its import and its failure by the record\'s download id', async () => {
  mocks.getHistory.mockResolvedValue({ records: [
    { eventType: 'downloadFailed', date: '2026-12-10T12:00:00Z', downloadId: 'BBB', data: { message: 'broken' } },
    { eventType: 'downloadFolderImported', date: '2026-12-10T10:40:00Z', downloadId: 'AAA', data: {} },
    { eventType: 'grabbed', date: '2026-12-10T10:30:00Z', downloadId: 'BBB', data: { indexer: 'Beta' } },
    { eventType: 'grabbed', date: '2026-12-10T10:00:00Z', downloadId: 'AAA', data: { indexer: 'Alpha', releaseGroup: 'GRP' } },
  ] });
  const { body } = await load();
  expect(body.latency).toEqual({ medianMins: 40, p90Mins: 40, samples: 1 });
  expect(body.indexers).toContainEqual({ name: 'Beta', grabs: 1, failures: 1 });
  expect(body.releaseGroups).toEqual([{ name: 'GRP', imports: 1 }]);
});

it('says nothing answered instead of reporting an empty history', async () => {
  mocks.getHistory.mockRejectedValue(new Error('connect ECONNREFUSED'));
  expect((await load()).status).toBe(502);
});
