import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { QBittorrentClient, QBittorrentLoginError } from '@/lib/qbittorrent-client';
import { NotServiceApiError } from '@/lib/service-response';

// What answers POST /api/v2/auth/login decides the error: qBittorrent's "Fails." is a
// wrong password; a page with no session is something that is not qBittorrent.
describe('qBittorrent sign-in', () => {
  let answer: string | number = 'Fails.';
  let cookie: string | undefined;
  let server: http.Server;
  let url = '';

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      req.resume();
      if (req.url === '/api/v2/auth/login') {
        // qBittorrent 5.2 and newer: an empty 204 and a cookie named after the port, or a 401.
        if (answer === 204) {
          res.writeHead(204, { 'set-cookie': 'QBT_SID_8080=abc; HttpOnly; SameSite=Lax; path=/' });
          return res.end();
        }
        if (answer === 401) {
          res.writeHead(401, { 'content-type': 'text/plain' });
          return res.end('Unauthorized');
        }
        const headers: http.OutgoingHttpHeaders = { 'content-type': 'text/plain' };
        if (answer === 'Ok.') headers['set-cookie'] = 'SID=abc; HttpOnly; path=/';
        res.writeHead(200, headers);
        return res.end(answer);
      }
      cookie = req.headers.cookie;
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('v5.1.2');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

  it('reads "Fails." as a refused username or password', async () => {
    answer = 'Fails.';
    await expect(new QBittorrentClient(url, 'wrong', 'admin').getVersion()).rejects.toBeInstanceOf(QBittorrentLoginError);
  });

  it('reads a page with no session as not qBittorrent', async () => {
    answer = '<!doctype html><title>Sign in</title>';
    await expect(new QBittorrentClient(url, 'any', 'admin').getVersion()).rejects.toBeInstanceOf(NotServiceApiError);
  });

  it('signs in when qBittorrent sets a session', async () => {
    answer = 'Ok.';
    await expect(new QBittorrentClient(url, 'right', 'admin').getVersion()).resolves.toBe('v5.1.2');
  });

  it('signs in to a newer version and sends its cookie back under the same name', async () => {
    answer = 204;
    await expect(new QBittorrentClient(url, 'right', 'admin').getVersion()).resolves.toBe('v5.1.2');
    expect(cookie).toBe('QBT_SID_8080=abc');
  });

  it("reads a newer version's 401 as a refused username or password", async () => {
    answer = 401;
    await expect(new QBittorrentClient(url, 'wrong', 'admin').getVersion()).rejects.toBeInstanceOf(QBittorrentLoginError);
  });
});
