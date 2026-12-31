import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';

const mocks = vi.hoisted(() => ({ writeLog: vi.fn(), userId: 'u0', signedIn: true, enabled: true }));
vi.mock('@/lib/auth', () => {
  const refused = () => NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  return {
    requireAuth: async () => (mocks.signedIn ? null : refused()),
    requireUser: async () => (mocks.signedIn ? { ok: true, user: { id: mocks.userId } } : { ok: false, response: refused() }),
  };
});
vi.mock('@/lib/app-settings', () => ({ getOrCreateAppSettings: async () => ({ logClientConsoleEnabled: mocks.enabled }) }));
vi.mock('@/lib/logger', () => ({ writeLog: mocks.writeLog }));
vi.mock('@/lib/api-logger', () => ({ withApiLogging: (handler: unknown) => handler }));
vi.mock('@/lib/redis', () => ({ getRedisClient: async () => { throw new Error('no Redis'); } }));

import { POST } from './route';

const post = (body: unknown) => POST(new NextRequest('http://localhost/api/logs/client', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
}));
const entry = (message: string) => ({ level: 'warn', message, source: 'client' });

let users = 0;
beforeEach(() => {
  mocks.writeLog.mockClear();
  mocks.signedIn = true;
  mocks.enabled = true;
  mocks.userId = `u${(users += 1)}`;
});

describe('POST /api/logs/client', () => {
  it('writes an ordinary upload', async () => {
    const res = await post({ logs: [entry('one'), entry('two')] });
    expect(await res.json()).toEqual({ accepted: 2 });
    expect(mocks.writeLog.mock.calls.map((call) => call[1])).toEqual(['one', 'two']);
  });

  it('refuses a body over 128 KB', async () => {
    const res = await post({ logs: [entry('x'.repeat(130 * 1024))] });
    expect(res.status).toBe(413);
    expect(mocks.writeLog).not.toHaveBeenCalled();
  });

  it('stops one user at about a megabyte in ten minutes, and not the next user', async () => {
    const batch = { logs: Array.from({ length: 12 }, () => entry('x'.repeat(8_000))) };
    const statuses: number[] = [];
    for (let i = 0; i < 20; i += 1) statuses.push((await post(batch)).status);
    expect(statuses[0]).toBe(200);
    expect(statuses.at(-1)).toBe(429);
    const written = mocks.writeLog.mock.calls.reduce((sum, call) => sum + (call[1] as string).length, 0);
    expect(written).toBeGreaterThan(800_000);
    expect(written).toBeLessThan(1024 * 1024);

    mocks.userId = 'someone-else';
    expect((await post(batch)).status).toBe(200);
  });

  it('counts empty entries too: each still writes a line', async () => {
    const batch = { logs: Array.from({ length: 100 }, () => ({})) };
    let res = await post(batch);
    for (let i = 0; i < 60 && res.status === 200; i += 1) res = await post(batch);
    expect(res.status).toBe(429);
  });

  it('writes nothing signed out, or with browser logging off', async () => {
    mocks.signedIn = false;
    expect((await post({ logs: [entry('a')] })).status).toBe(401);
    mocks.signedIn = true;
    mocks.enabled = false;
    expect(await (await post({ logs: [entry('a')] })).json()).toEqual({ accepted: 0 });
    expect(mocks.writeLog).not.toHaveBeenCalled();
  });
});
