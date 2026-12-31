import http, { ServerResponse } from 'http';
import type { AddressInfo } from 'net';
import { gzipSync } from 'zlib';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { NodeNextRequest, NodeNextResponse } from 'next/dist/server/base-http/node';
import { sendResponse } from 'next/dist/server/send-response';

vi.mock('@/lib/auth', () => ({ requireUserCapability: async () => ({ ok: true, user: { id: 'member' } }) }));
vi.mock('@/lib/db', () => ({ prisma: { serviceConnection: { findFirst: async () => ({ url: 'http://jellyfin.test' }) } } }));
vi.mock('@/lib/service-connection-secrets', () => ({ getConnectionHeaders: () => ({}) }));
vi.mock('@/lib/jellyfin-token', () => ({ readJellyfinToken: () => 'member-token', invalidateJellyfinToken: vi.fn() }));
vi.mock('@/lib/jellyfin-playback/item-access', () => ({ canUserAccessItem: async () => true }));
import { GET, HEAD } from '@/app/api/jellyfin/media/[...path]/route';
import { restoreResponseLength } from '@/lib/response-length';

/**
 * The media proxy's answer as a browser gets it: through Next's own sender,
 * over a real socket. Safari's engine refuses a film without its length.
 */

const writeHead = ServerResponse.prototype.writeHead;
const upstream = vi.fn<() => Response>();
let server: http.Server;
beforeEach(async () => {
  restoreResponseLength();
  vi.stubGlobal('fetch', vi.fn(async () => upstream()));
  const path = ['Videos', '0123456789abcdef0123456789abcdef', 'stream.mp4'];
  server = http.createServer((req, res) => {
    if (req.headers['x-test-gzip']) res.setHeader('Content-Encoding', 'gzip');
    const handler = req.method === 'HEAD' ? HEAD : GET;
    void handler(new NextRequest(`http://helprr.test/${path.join('/')}`, { method: req.method }), { params: Promise.resolve({ path }) })
      .then((response) => sendResponse(new NodeNextRequest(req), new NodeNextResponse(res), response));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
});
afterEach(() => {
  ServerResponse.prototype.writeHead = writeHead;
  server.close();
  vi.unstubAllGlobals();
});

function ask(method = 'GET', headers: Record<string, string> = {}) {
  return new Promise<{ status?: number; headers: http.IncomingHttpHeaders; body: string }>((resolve, reject) => {
    http.request({ host: '127.0.0.1', port: (server.address() as AddressInfo).port, method, headers, agent: false }, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; }).on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    }).on('error', reject).end();
  });
}

it.each([200, 206])('gives a film its length in a %i answer', async (status) => {
  upstream.mockReturnValue(new Response('0123456789', { status, headers: { 'Content-Type': 'video/mp4', 'Content-Length': '10' } }));
  const answer = await ask();
  expect(answer.status).toBe(status);
  expect(answer.headers['content-length']).toBe('10');
  expect(answer.headers['transfer-encoding']).toBeUndefined();
  expect(answer.headers).not.toHaveProperty('x-helprr-content-length');
  expect(answer.body).toBe('0123456789');
});

it('answers HEAD with the length and no body', async () => {
  upstream.mockReturnValue(new Response(null, { headers: { 'Content-Length': '10' } }));
  const answer = await ask('HEAD');
  expect(answer.headers['content-length']).toBe('10');
  expect(answer.body).toBe('');
});

it('states no length for HEAD on a playlist, which GET rewrites', async () => {
  upstream.mockReturnValue(new Response(null, { headers: { 'Content-Type': 'application/x-mpegURL', 'Content-Length': '10' } }));
  expect((await ask('HEAD')).headers['content-length']).toBeUndefined();
});

it('states no length for a body Jellyfin compressed, that Helprr compresses, or of unknown length', async () => {
  upstream.mockReturnValue(new Response('WEBVTT', { headers: { 'Content-Encoding': 'gzip', 'Content-Length': String(gzipSync('WEBVTT').length) } }));
  const unpacked = await ask();
  expect(unpacked.headers['content-length']).toBeUndefined();
  expect(unpacked.body).toBe('WEBVTT');

  upstream.mockReturnValue(new Response('WEBVTT', { headers: { 'Content-Length': '6' } }));
  const packed = await ask('GET', { 'x-test-gzip': '1' });
  expect(packed.headers['content-length']).toBeUndefined();
  expect(packed.headers).not.toHaveProperty('x-helprr-content-length');

  upstream.mockReturnValue(new Response('live', { headers: { 'Content-Type': 'video/mp2t' } }));
  const live = await ask();
  expect(live.headers['content-length']).toBeUndefined();
  expect(live.body).toBe('live');
});
