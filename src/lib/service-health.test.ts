import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ServiceConnection } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/db', () => ({ prisma: {} }));
vi.mock('@/lib/service-connection-secrets', async (original) => ({
  ...(await original<typeof import('@/lib/service-connection-secrets')>()),
  getConnectionHeaders: () => ({}),
}));

import { probeServiceHealth } from './service-health';

const APPS = ['SONARR', 'RADARR', 'LIDARR', 'PROWLARR', 'JELLYFIN', 'QBITTORRENT', 'SEERR'] as const;

let answer: (path: string) => { type: string; body: string };
const server = http.createServer((req, res) => {
  const { type, body } = answer(req.url ?? '');
  // qBittorrent's login needs a session cookie, whatever the rest answers.
  res.writeHead(200, { 'content-type': type, 'set-cookie': 'SID=test; path=/' });
  res.end(body);
});

beforeAll(() => new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); }));
afterAll(() => new Promise<void>((resolve) => { server.close(() => resolve()); }));

function connection(type: (typeof APPS)[number], id: string): ServiceConnection {
  return {
    id, type, label: type, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    apiKey: 'test', username: 'test', updatedAt: new Date(0),
  } as ServiceConnection;
}

function asTheApp(path: string) {
  if (path.includes('/auth/login')) return { type: 'text/plain', body: 'Ok.' };
  if (path.includes('/app/version')) return { type: 'text/plain', body: 'v5.1.0' };
  if (path.includes('/System/Info')) return { type: 'application/json', body: '{"Version":"10.11.0","Id":"1"}' };
  if (path.includes('/auth/me')) return { type: 'application/json', body: '{"id":1}' };
  return { type: 'application/json', body: '{"version":"4.0.0.1"}' };
}

describe('probeServiceHealth', () => {
  it.each(APPS)('%s is healthy when the app itself answers', async (type) => {
    answer = asTheApp;
    expect(await probeServiceHealth(connection(type, `up-${type}`))).toEqual({ ok: true });
  });

  it.each(APPS)('%s is not healthy when a web page answers in its place', async (type) => {
    answer = (path) => path.includes('/auth/login')
      ? { type: 'text/plain', body: 'Ok.' }
      : { type: 'text/html', body: '<html><title>502 Bad Gateway</title></html>' };
    expect(await probeServiceHealth(connection(type, `page-${type}`))).toEqual({
      ok: false,
      error: 'The address did not answer like the service API',
    });
  });
});
