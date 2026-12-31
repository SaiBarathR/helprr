import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';
import { can } from '@/lib/permissions';
import type { Capability } from '@/lib/capabilities';

// The Sonarr routes Activity's managers use (release search and grab, rename
// preview, commands, download clients) act on that library: activity.manage
// alone is not enough, a manager also needs series.view. Real permission resolution.

const mocks = vi.hoisted(() => ({
  user: {} as Record<string, unknown>,
  sonarr: {
    getReleases: vi.fn(async () => []),
    grabRelease: vi.fn(async () => undefined),
    getRenamePreview: vi.fn(async () => []),
    searchEpisode: vi.fn(async () => ({ id: 1 })),
    getCommand: vi.fn(async () => ({ id: 1, status: 'completed' })),
    getDownloadClients: vi.fn(async () => []),
  },
}));

vi.mock('@/lib/auth', () => {
  const gate = (caps: readonly Capability[]) => (caps.every((cap) => can(mocks.user as never, cap))
    ? { ok: true, user: mocks.user, session: {} }
    : { ok: false, response: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) });
  return {
    requireUserCapability: async (cap: Capability) => gate([cap]),
    requireUserAllCapabilities: async (caps: readonly Capability[]) => gate(caps),
  };
});
vi.mock('@/lib/api-logger', () => ({ withApiLogging: (handler: unknown) => handler }));
vi.mock('@/lib/service-helpers', () => ({ getSonarrClient: async () => mocks.sonarr }));
vi.mock('@/lib/arr-instances', () => ({ resolveConnection: async (_type: string, instanceId?: string | null) => ({ id: instanceId || 'default' }) }));
vi.mock('@/lib/cache/tagged-library', () => ({ invalidateOnCommandComplete: vi.fn(), MUTATING_COMMANDS: new Set() }));
// Release tokens have their own tests (arr-release-tokens-routes); here only who may call.
vi.mock('@/lib/release-tokens', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/release-tokens')>()),
  withReleaseTokens: async (_scope: string, _user: string, releases: unknown[]) => releases,
  resolveReleaseToken: async () => ({ guid: 'g', indexerId: 2 }),
}));

import { GET as releases, POST as grab } from './release/route';
import { GET as renamePreview } from './rename/route';
import { POST as command } from './command/route';
import { GET as commandStatus } from './command/[id]/route';
import { GET as downloadClients } from './downloadclient/route';

const ADMIN = { id: 'admin', role: 'admin', template: 'admin', permissions: {} };
const MANAGER = { id: 'manager', role: 'member', template: 'member', permissions: { 'activity.manage': true } };
const NO_VIEW = { id: 'no-view', role: 'member', template: 'member', permissions: { 'activity.manage': true, 'series.view': false } };

const url = (path: string) => `http://localhost/api/sonarr/${path}`;
const calls = [
  ['release search', () => releases(new NextRequest(url('release?episodeId=4&instanceId=i-1')))],
  ['release grab', () => grab(new NextRequest(url('release?instanceId=i-1'), { method: 'POST', body: JSON.stringify({ guid: 'g', indexerId: 2 }) }))],
  ['rename preview', () => renamePreview(new NextRequest(url('rename?seriesId=3&instanceId=i-1')))],
  ['search', () => command(new NextRequest(url('command?instanceId=i-1'), { method: 'POST', body: JSON.stringify({ name: 'EpisodeSearch', episodeIds: [4] }) }))],
  ['command status', () => commandStatus(new NextRequest(url('command/1?instanceId=i-1')), { params: Promise.resolve({ id: '1' }) })],
  ['download clients', () => downloadClients(new NextRequest(url('downloadclient?instanceId=i-1')))],
] as const;

beforeEach(() => vi.clearAllMocks());

describe.each(calls)('Sonarr %s', (_name, call) => {
  it.each([['an admin', ADMIN], ['a manager with series.view', MANAGER]])('is allowed for %s', async (_label, user) => {
    mocks.user = user;
    expect((await call()).status).toBe(200);
  });

  it('is refused to a manager without series.view, asking Sonarr nothing', async () => {
    mocks.user = NO_VIEW;
    expect((await call()).status).toBe(403);
    for (const fn of Object.values(mocks.sonarr)) expect(fn).not.toHaveBeenCalled();
  });
});
