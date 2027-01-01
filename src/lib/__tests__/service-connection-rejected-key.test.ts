import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The client signs the user out when this app's own API answers 401. The
 * connection routes passed a service's 401 straight through, so testing or
 * saving a connection with a mistyped key sent the user to the sign-in page.
 */

const mocks = vi.hoisted(() => ({ auth: vi.fn(), upstream: vi.fn(), findFirst: vi.fn(), create: vi.fn() }));
const upstreamError = (status: number) => Object.assign(new Error(`Request failed with status code ${status}`), { response: { status } });

vi.mock('@/lib/auth', () => ({ requireUserCapability: mocks.auth }));
vi.mock('@/lib/api-logger', () => ({ withApiLogging: (fn: unknown) => fn }));
vi.mock('@/lib/db', () => ({
  prisma: { serviceConnection: { findFirst: mocks.findFirst, findUnique: vi.fn(), update: vi.fn(), create: mocks.create } },
}));
vi.mock('@/lib/sonarr-client', () => ({ SonarrClient: class { getSystemStatus = mocks.upstream; } }));
vi.mock('@/lib/radarr-client', () => ({ RadarrClient: class {} }));
vi.mock('@/lib/lidarr-client', () => ({ LidarrClient: class {} }));
vi.mock('@/lib/prowlarr-client', () => ({ ProwlarrClient: class {} }));
vi.mock('@/lib/qbittorrent-client', () => {
  class QBittorrentLoginError extends Error {}
  return { QBittorrentLoginError, QBittorrentClient: class { getVersion = mocks.upstream; } };
});
vi.mock('@/lib/tmdb-client', () => ({ TmdbClient: class { testAddress = mocks.upstream; } }));
vi.mock('@/lib/seerr-client', () => ({ SeerrClient: class {} }));
vi.mock('@/lib/jellyfin-client', () => ({
  JellyfinClient: class {
    getSystemInfo = mocks.upstream;
    resolveCurrentUser = mocks.upstream;
    hasAdminAccess = mocks.upstream;
  },
}));
vi.mock('@/lib/arr-instances', () => ({
  clearConnectionMemo: vi.fn(),
  ensureDefaultForType: vi.fn(),
  isArrType: (type: string) => ['SONARR', 'RADARR', 'LIDARR'].includes(type),
  isMultiInstanceType: (type: string) => ['SONARR', 'RADARR', 'LIDARR', 'QBITTORRENT'].includes(type),
}));
vi.mock('@/lib/settings/service-config', () => ({ findServiceByType: () => ({ label: 'Jellyfin' }) }));

import { POST as testConnection } from '@/app/api/services/test/route';
import { POST as saveConnection } from '@/app/api/services/route';

const post = (handler: (request: NextRequest) => Promise<Response>, path: string, body: unknown) =>
  handler(new NextRequest(`http://helprr.test${path}`, { method: 'POST', body: JSON.stringify(body) }));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.auth.mockResolvedValue({ ok: true, user: { id: 'admin', role: 'admin' } });
  mocks.findFirst.mockResolvedValue(null);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('a key the service turns down', () => {
  it('fails a connection test without looking like an expired session', async () => {
    mocks.upstream.mockRejectedValue(upstreamError(401));
    const res = await post(testConnection, '/api/services/test', { type: 'SONARR', url: 'http://sonarr.lan:8989', apiKey: 'mistyped' });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ success: false, error: 'The service rejected the API key', help: 'the-key-was-refused' });
  });

  it('treats a refused qBittorrent sign-in as a refused key', async () => {
    const { QBittorrentLoginError } = await import('@/lib/qbittorrent-client');
    mocks.upstream.mockRejectedValue(new QBittorrentLoginError('Fails.'));
    const res = await post(testConnection, '/api/services/test', { type: 'QBITTORRENT', url: 'http://qbit.lan:8080', apiKey: 'wrong', username: 'admin' });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ success: false, error: 'qBittorrent refused the sign-in. Check the username and password, and that the port in the address is the Web UI port set in qBittorrent.', help: 'the-key-was-refused' });
  });

  it('says a 403 from qBittorrent is a block, not a wrong password', async () => {
    mocks.upstream.mockRejectedValue(upstreamError(403));
    const res = await post(testConnection, '/api/services/test', { type: 'QBITTORRENT', url: 'http://qbit.lan:8080', apiKey: 'right', username: 'admin' });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body).toMatchObject({ success: false, help: 'qbittorrent-blocks-helprr' });
    expect(body.error).toMatch(/blocks the address for a while/);
  });

  it('keeps the Jellyfin wording for a Jellyfin test', async () => {
    mocks.upstream.mockRejectedValue(upstreamError(401));
    const res = await post(testConnection, '/api/services/test', { type: 'JELLYFIN', url: 'http://jellyfin.lan:8096', apiKey: 'mistyped' });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ success: false, error: 'Invalid Jellyfin API key or Jellyfin rejected token auth', help: 'the-key-was-refused' });
  });

  it('fails a Jellyfin save the same way', async () => {
    mocks.upstream.mockRejectedValue(upstreamError(401));
    const res = await post(saveConnection, '/api/services', { type: 'JELLYFIN', url: 'http://jellyfin.lan:8096', apiKey: 'mistyped' });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Invalid Jellyfin API key or Jellyfin rejected token auth' });
  });

  it('does not save a key TMDB refused', async () => {
    mocks.upstream.mockRejectedValue(upstreamError(401));
    const res = await post(saveConnection, '/api/services', { type: 'TMDB', url: 'https://api.themoviedb.org/3', apiKey: 'mistyped' });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'TMDB refused this API key, so it was not saved' });
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it.each([
    ['cannot be reached', Object.assign(new Error('getaddrinfo EAI_AGAIN'), { code: 'EAI_AGAIN' })],
    ['is down', upstreamError(503)],
  ])('still saves a TMDB key while TMDB %s', async (_why, error) => {
    mocks.upstream.mockRejectedValue(error);
    mocks.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'c1', ...data }));
    const res = await post(saveConnection, '/api/services', { type: 'TMDB', url: 'https://api.themoviedb.org/3', apiKey: 'typed' });
    expect(res.status).toBe(200);
    expect(mocks.create).toHaveBeenCalledOnce();
  });

  it.each([
    [403, 'Connection test failed', undefined],
    [404, 'Something answered, but not the API. Check the address, and the base path if the app has one.', 'it-answered-but-not-as-that-app'],
  ])('still passes a %i from the service through', async (status, error, help) => {
    mocks.upstream.mockRejectedValue(upstreamError(status));
    const res = await post(testConnection, '/api/services/test', { type: 'SONARR', url: 'http://sonarr.lan:8989', apiKey: 'typed' });
    expect(res.status).toBe(status);
    expect(await res.json()).toEqual({ success: false, error, ...(help && { help }) });
  });
});
