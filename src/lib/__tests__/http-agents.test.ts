import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { keepAliveHttpAgent, keepAliveHttpsAgent } from '@/lib/http-agents';
import { SonarrClient } from '@/lib/sonarr-client';

let server: http.Server;
afterEach(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }));

/** One call to an app, then how long the connection it left open may stay unused. */
async function idleLimit(headers: Record<string, string>): Promise<number | undefined> {
  server = http.createServer((_req, res) => res.writeHead(200, { 'Content-Type': 'application/json', ...headers }).end('{}'));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new SonarrClient(`http://127.0.0.1:${port}`, 'key').getSystemStatus();
  await new Promise((resolve) => setImmediate(resolve));
  const [name] = Object.keys(keepAliveHttpAgent.freeSockets).filter((key) => key.includes(`:${port}:`));
  return keepAliveHttpAgent.freeSockets[name]?.[0]?.timeout;
}

describe('connections kept open to the apps', () => {
  it('are closed before qBittorrent would, which does not announce its 7 seconds', async () => {
    expect(await idleLimit({ Connection: 'keep-alive' })).toBe(5_000);
    expect(keepAliveHttpsAgent.options.timeout).toBe(5_000);
  });

  it('are closed before the shorter limit an app announces', async () => {
    expect(await idleLimit({ Connection: 'keep-alive', 'Keep-Alive': 'timeout=3' })).toBe(2_000);
  });
});
