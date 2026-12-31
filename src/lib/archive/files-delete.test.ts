import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ requestFileDelete: vi.fn() }));
vi.mock('./files', () => ({ requestFileDelete: mocks.requestFileDelete }));
vi.mock('@/lib/logger', () => ({ logger: { warn: vi.fn() } }));

import { deleteFilesResponse } from './files-delete';

const actor = { id: 'u', username: 'sai' };
const send = (body: unknown) => deleteFilesResponse(new NextRequest('http://test/x', { method: 'POST', body: JSON.stringify(body) }), actor, 'YOUTUBE');

describe('deleting many files', () => {
  beforeEach(() => mocks.requestFileDelete.mockReset());

  it('says what happened to every one, and carries on past a failure', async () => {
    mocks.requestFileDelete.mockImplementation(async (id: string) => {
      if (id === 'broken') throw new Error('database');
      return { free: 'queued', running: 'busy', gone: 'missing', last: 'queued' }[id];
    });
    const response = await send({ fileIds: ['free', 'running', 'gone', 'broken', 'last', 'free'] });
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ queued: ['free', 'last'], busy: ['running'], failed: ['gone', 'broken'] });
    expect(mocks.requestFileDelete).toHaveBeenCalledTimes(5);
    expect(mocks.requestFileDelete).toHaveBeenCalledWith('free', actor, 'YOUTUBE');
  });

  it.each([
    ['nothing', {}],
    ['an empty list', { fileIds: [] }],
    ['ids that are not text', { fileIds: [1] }],
    ['more than a hundred', { fileIds: Array.from({ length: 101 }, (_, index) => `f${index}`) }],
  ])('refuses %s', async (_name, body) => {
    expect((await send(body)).status).toBe(400);
    expect(mocks.requestFileDelete).not.toHaveBeenCalled();
  });
});
