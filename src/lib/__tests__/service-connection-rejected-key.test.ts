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
  prisma: { serviceConnection: { findFirst: mocks.findFirst, findUnique: vi.fn(), findMany: vi.fn(async () => []), update: vi.fn(), create: mocks.create } },
}));
vi.mock('@/lib/sonarr-client', () => ({ SonarrClient: class { getSystemStatus = mocks.upstream; } }));
vi.mock('@/lib/radarr-client', () => ({ RadarrClient: class {} }));
vi.mock('@/lib/lidarr-client', () => ({ LidarrClient: class {} }));
vi.mock('@/lib/prowlarr-client', () => ({ ProwlarrClient: class {} }));
vi.mock('@/lib/qbittorrent-client', () => {
  class QBittorrentLoginError extends Error {}
  return { QBittorrentLoginError, QBittorrentClient: class { getVersion = mocks.upstream; } };
});
vi.mock('@/lib/tmdb-client', () => ({ TmdbClient: class { testAddress = mocks.upstream; validateConnection = async () => {}; } }));
vi.mock('@/lib/seerr-client', () => ({ SeerrClient: class { verify = mocks.upstream; getStatus = mocks.upstream; } }));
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
import { probeServiceHealth } from '@/lib/service-health';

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

// Such a key can still be saved, so the answer goes along with the saved connection:
// its page must not say "Connected" then.
describe('the last answer about a saved key', () => {
  const save = async (body: Record<string, unknown>) => {
    mocks.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'c1', ...data }));
    const res = await post(saveConnection, '/api/services', { label: 'Main', ...body });
    expect(res.status).toBe(200);
    return (await res.json()).keyAnswer;
  };
  const test = (body: unknown) => post(testConnection, '/api/services/test', body);

  it('is what the test of exactly that connection said', async () => {
    const wrong = { type: 'SONARR', url: 'http://answer.lan:8989', apiKey: 'wrong' };
    expect(await save(wrong)).toBeUndefined();
    mocks.upstream.mockRejectedValue(upstreamError(401));
    await test(wrong);
    expect(await save({ ...wrong, url: 'http://answer.lan:8989/' })).toBe('refused');
    expect(await save({ ...wrong, apiKey: 'another' })).toBeUndefined();

    // The app was given that key since.
    mocks.upstream.mockResolvedValue({ version: '4.0.0', appName: 'Sonarr' });
    await test(wrong);
    expect(await save(wrong)).toBe('accepted');

    // Being down says nothing about the key.
    mocks.upstream.mockRejectedValue(upstreamError(503));
    await test(wrong);
    expect(await save(wrong)).toBe('accepted');
  });

  it('knows how qBittorrent and Seerr say no', async () => {
    const { QBittorrentLoginError } = await import('@/lib/qbittorrent-client');
    const qbit = { type: 'QBITTORRENT', url: 'http://answer.lan:8080', apiKey: 'wrong', username: 'admin' };
    mocks.upstream.mockRejectedValue(new QBittorrentLoginError('Fails.'));
    await test(qbit);
    expect(await save(qbit)).toBe('refused');
    expect(await save({ ...qbit, username: 'other' })).toBeUndefined();

    const seerr = { type: 'SEERR', url: 'http://answer.lan:5055', apiKey: 'wrong' };
    mocks.upstream.mockRejectedValue(upstreamError(403));
    await test(seerr);
    expect(await save(seerr)).toBe('refused');
  });

  it('is also taken from the reachability check', async () => {
    const connection = { type: 'SONARR', url: 'http://probed.lan:8989', apiKey: 'changed-since' };
    mocks.upstream.mockRejectedValue(upstreamError(401));
    await probeServiceHealth({ id: 'c1', username: null, customHeaders: null, ...connection } as never);
    expect(await save(connection)).toBe('refused');
    mocks.upstream.mockResolvedValue({ version: '4.0.0' });
    await probeServiceHealth({ id: 'c1', username: null, customHeaders: null, ...connection } as never);
    expect(await save(connection)).toBe('accepted');
  });

  it('stays refused while the reachability check only reads what TMDB said before', async () => {
    const connection = { type: 'TMDB', url: 'https://api.themoviedb.org/3', apiKey: 'revoked' };
    mocks.upstream.mockRejectedValue(upstreamError(401));
    await test(connection);
    await probeServiceHealth({ id: 'c1', username: null, customHeaders: null, ...connection } as never);
    mocks.upstream.mockRejectedValue(upstreamError(503));
    expect(await save(connection)).toBe('refused');
  });
});
