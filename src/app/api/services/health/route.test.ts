import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ user: {} as Record<string, unknown>, cached: null as unknown }));

vi.mock('@/lib/auth', () => ({ requireUser: async () => ({ ok: true, user: mocks.user }) }));
vi.mock('@/lib/api-logger', () => ({ withApiLogging: (fn: unknown) => fn }));
vi.mock('@/lib/db', () => ({ prisma: { serviceConnection: { findMany: async () => [{ id: 'son-1', type: 'SONARR', label: 'HD' }, { id: 'rad-1', type: 'RADARR', label: 'Radarr' }] } } }));
vi.mock('@/lib/service-health', () => ({
  SERVICE_LABELS: { SONARR: 'Sonarr', RADARR: 'Radarr' },
  probeServiceHealth: async ({ type }: { type: string }) => (type === 'SONARR' ? { ok: false, error: 'connect ECONNREFUSED 10.0.0.5:8989' } : { ok: true }),
}));
vi.mock('@/lib/cache/json-cache', () => ({
  getCachedJson: async () => mocks.cached,
  setCachedJson: async (_scope: string, _key: string, value: unknown) => { mocks.cached = value; },
}));

import { GET } from './route';

const member = (permissions = {}) => ({ id: 'm1', role: 'member', template: 'member', permissions });
const read = async (user: Record<string, unknown>) => {
  mocks.user = user;
  return (await GET(new Request('http://helprr.test/api/services/health') as never, undefined as never)).json();
};

beforeEach(() => { mocks.cached = null; });

it('shows why a service is down, which names its address, only to those who manage the connections', async () => {
  const shown = await read(member());
  expect(shown).toEqual([
    { instanceId: 'son-1', type: 'SONARR', name: 'Sonarr', label: 'HD', ok: false },
    { instanceId: 'rad-1', type: 'RADARR', name: 'Radarr', label: 'Radarr', ok: true },
  ]);

  // The same cached probe, read by someone who manages connections.
  for (const user of [{ id: 'a1', role: 'admin' }, member({ 'settings.instances': true })]) {
    expect((await read(user))[0].error).toBe('connect ECONNREFUSED 10.0.0.5:8989');
  }
  // And a member again, from that cache.
  expect(await read(member())).toEqual(shown);
});
