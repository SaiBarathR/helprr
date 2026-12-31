import { AsyncLocalStorage } from 'node:async_hooks';
import dns from 'node:dns';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createGuardedLookup, OutboundAddressError } from '@/lib/outbound-url';
import { shareConcurrentLookups } from '@/lib/shared-lookups';

const systemLookup = dns.lookup;
const systemPromiseLookup = dns.promises.lookup;
type Answer = (error: Error | null, address?: unknown, family?: number) => void;
/** The system lookup, answered by hand: a name server that says nothing until told to. */
const pending: Array<{ hostname: string; options: dns.LookupOptions; answer: Answer }> = [];
const fakeLookup = vi.fn<(hostname: string, options: dns.LookupOptions, answer: Answer) => void>();
const settled = () => new Promise((resolve) => setImmediate(resolve));

beforeEach(() => {
  pending.length = 0;
  fakeLookup.mockReset();
  fakeLookup.mockImplementation((hostname, options, answer) => void pending.push({ hostname, options, answer }));
  dns.lookup = Object.defineProperties(
    ((...args: Parameters<typeof fakeLookup>) => fakeLookup(...args)) as unknown as typeof dns.lookup,
    Object.getOwnPropertyDescriptors(systemLookup), // with the marker util.promisify reads
  );
  shareConcurrentLookups();
  // Vitest runs `import { lookup }` as an ES module, which copies it; the server build reads it from dns each time.
  syncBuiltinESMExports();
});
afterEach(() => {
  dns.lookup = systemLookup;
  dns.promises.lookup = systemPromiseLookup;
  syncBuiltinESMExports();
});

describe('shared name lookups', () => {
  it('looks a name up once for everyone waiting for it, and each other name apart', async () => {
    const poster = Array.from({ length: 20 }, () => vi.fn());
    for (const callback of poster) dns.lookup('image.tmdb.org', { all: true }, callback);
    const sonarr = vi.fn();
    dns.lookup('sonarr', { all: true }, sonarr);

    expect(pending.map((lookup) => lookup.hostname)).toEqual(['image.tmdb.org', 'sonarr']);
    pending[1].answer(null, [{ address: '172.18.0.5', family: 4 }]);
    await settled();
    expect(sonarr).toHaveBeenCalledExactlyOnceWith(null, [{ address: '172.18.0.5', family: 4 }]);

    const failure = new Error('EAI_AGAIN');
    pending[0].answer(failure);
    await settled();
    for (const callback of poster) expect(callback).toHaveBeenCalledExactlyOnceWith(failure);
  });

  it('keeps nothing: the next request gets a new lookup, after an answer or a failure', async () => {
    const seen: unknown[] = [];
    const ask = () => dns.lookup('sonarr', (error, address) => seen.push(error?.message ?? address));
    ask();
    pending[0].answer(null, '172.18.0.5', 4);
    await settled();
    ask();
    pending[1].answer(new Error('EAI_AGAIN'));
    await settled();
    ask();
    pending[2].answer(null, '172.18.0.9', 4);
    await settled();
    expect(seen).toEqual(['172.18.0.5', 'EAI_AGAIN', '172.18.0.9']);
  });

  it('does not mix requests that ask for something else', () => {
    dns.lookup('sonarr', () => undefined);
    dns.lookup('sonarr', 4, () => undefined);
    dns.lookup('sonarr', { family: 6 }, () => undefined);
    dns.lookup('sonarr', { all: true }, () => undefined);
    dns.lookup('sonarr', { hints: dns.ADDRCONFIG }, () => undefined);
    dns.lookup('sonarr', { order: 'ipv6first' }, () => undefined);
    dns.lookup('sonarr', { verbatim: true }, () => undefined);
    expect(pending.map((lookup) => lookup.options)).toEqual([
      {}, { family: 4 }, { family: 6 }, { all: true }, { hints: dns.ADDRCONFIG }, { order: 'ipv6first' }, { verbatim: true },
    ]);
  });

  it('answers the others when one caller throws', async () => {
    const crash = vi.fn();
    const own = process.listeners('uncaughtException');
    process.removeAllListeners('uncaughtException');
    process.once('uncaughtException', crash);
    try {
      dns.lookup('sonarr', () => { throw new Error('one caller'); });
      const other = vi.fn();
      dns.lookup('sonarr', other);
      try { pending[0].answer(null, '172.18.0.5', 4); } catch { /* a direct call throws here */ }
      await settled();
      expect(other).toHaveBeenCalledExactlyOnceWith(null, '172.18.0.5', 4);
      expect(crash).toHaveBeenCalledOnce();
    } finally {
      process.removeListener('uncaughtException', crash);
      for (const listener of own) process.on('uncaughtException', listener);
    }
  });

  it('shares the promise form too', async () => {
    const both = [dns.promises.lookup('sonarr'), dns.promises.lookup('sonarr')];
    const all = dns.promises.lookup('sonarr', { all: true });
    expect(pending).toHaveLength(2);
    pending[0].answer(null, '172.18.0.5', 4);
    pending[1].answer(null, [{ address: '172.18.0.5', family: 4 }]);
    expect(await Promise.all(both)).toEqual([{ address: '172.18.0.5', family: 4 }, { address: '172.18.0.5', family: 4 }]);
    expect(await all).toEqual([{ address: '172.18.0.5', family: 4 }]);
    const failed = dns.promises.lookup('sonarr');
    pending[2].answer(new Error('EAI_AGAIN'));
    await expect(failed).rejects.toThrow('EAI_AGAIN');
  });

  it('answers each caller in its own request context', async () => {
    const context = new AsyncLocalStorage<string>();
    const seen: unknown[] = [];
    for (const user of ['anna', 'ben']) context.run(user, () => dns.lookup('jellyfin', () => seen.push(context.getStore())));
    pending[0].answer(null, '172.18.0.5', 4);
    await settled();
    expect(fakeLookup).toHaveBeenCalledOnce();
    expect(seen).toEqual(['anna', 'ben']);
  });

  it('leaves the outbound address checks to refuse a shared answer, each by its own rules', async () => {
    const admin = vi.fn();
    const member = vi.fn();
    createGuardedLookup({ allowPrivate: true })('ntfy.example.org', { all: true }, admin);
    createGuardedLookup({ allowPrivate: false })('ntfy.example.org', { all: true }, member);
    expect(fakeLookup).toHaveBeenCalledOnce();
    pending[0].answer(null, [{ address: '192.168.1.5', family: 4 }]);
    await settled();
    expect(admin).toHaveBeenCalledWith(null, [{ address: '192.168.1.5', family: 4 }]);
    expect(member.mock.calls[0][0]).toBeInstanceOf(OutboundAddressError);

    // A name that points at a refused address later is refused then.
    const later = vi.fn();
    createGuardedLookup({ allowPrivate: true })('ntfy.example.org', { all: true }, later);
    pending[1].answer(null, [{ address: '169.254.169.254', family: 4 }]);
    await settled();
    expect(later.mock.calls[0][0]).toBeInstanceOf(OutboundAddressError);
  });

  it('is what fetch and http requests use', async () => {
    fakeLookup.mockImplementation((_hostname, options, answer) => {
      setTimeout(() => (options.all ? answer(null, [{ address: '127.0.0.1', family: 4 }]) : answer(null, '127.0.0.1', 4)), 100);
    });
    const server = http.createServer((_, response) => response.end('ok')).listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    const url = `http://sonarr.test:${(server.address() as AddressInfo).port}/`;
    try {
      const viaFetch = [fetch(url), fetch(url)].map((response) => response.then((r) => r.text()));
      const viaHttp = new Promise((resolve, reject) => http.get(url, { agent: false }, (r) => resolve(r.resume().statusCode)).on('error', reject));
      expect(await Promise.all(viaFetch)).toEqual(['ok', 'ok']);
      expect(await viaHttp).toBe(200);
      // The server's own listen address is looked up as well.
      expect(fakeLookup.mock.calls.filter(([hostname]) => hostname === 'sonarr.test')).toHaveLength(1);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });

  it('keeps the real lookup working, its argument errors and its promisified form included', async () => {
    dns.lookup = systemLookup;
    shareConcurrentLookups();
    expect(await promisify(dns.lookup)('127.0.0.1')).toEqual({ address: '127.0.0.1', family: 4 });
    expect(await dns.promises.lookup('127.0.0.1')).toEqual({ address: '127.0.0.1', family: 4 });
    expect(await dns.promises.lookup('127.0.0.1', { all: true })).toEqual([{ address: '127.0.0.1', family: 4 }]);
    // Twice: nothing may be left waiting for the lookup that never started.
    for (let i = 0; i < 2; i++) expect(() => dns.lookup('localhost', { family: 5 }, () => undefined)).toThrow(/family/);
  });

  it('has threads to spare in the image: Node looks names up on half of them', () => {
    const dockerfile = readFileSync(path.join(process.cwd(), 'Dockerfile'), 'utf8');
    expect(Number(/^ENV UV_THREADPOOL_SIZE=(\d+)$/m.exec(dockerfile)?.[1])).toBeGreaterThanOrEqual(32);
  });
});
