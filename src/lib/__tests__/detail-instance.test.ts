import { readdirSync, readFileSync } from 'fs';
import path from 'path';
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Item ids are only unique within an instance. A detail page opened without `?instance=`
// shows the default's item, and what it then deletes or saves must reach that same
// instance, also after another one became the default.

const mocks = vi.hoisted(() => ({ defaultId: 'one', calls: [] as Array<{ instance: string; call: string; body?: unknown }> }));

vi.mock('@/lib/auth', () => ({
  requireUserCapability: async () => ({ ok: true, user: { id: 'a', role: 'admin', template: 'admin', permissions: {} }, session: {} }),
}));
vi.mock('@/lib/api-logger', () => ({ withApiLogging: (handler: unknown) => handler }));
vi.mock('@/lib/arr-instances', () => ({
  resolveConnection: async (_type: string, instanceId?: string | null) => ({ id: instanceId || mocks.defaultId }),
}));
vi.mock('@/lib/service-helpers', () => {
  const client = async (instanceId?: string) => {
    const instance = instanceId || mocks.defaultId;
    const get = async (id: number) => ({ id, title: `Item of ${instance}`, path: '/media/Item' });
    const save = async (body: Record<string, unknown>) => { mocks.calls.push({ instance, call: 'update', body }); return body; };
    const remove = async () => { mocks.calls.push({ instance, call: 'delete' }); };
    return {
      getMovieById: get, updateMovie: save, deleteMovie: remove,
      getSeriesById: get, updateSeries: save, deleteSeries: remove,
      getArtistById: get, updateArtist: save, deleteArtist: remove,
      getAlbumById: get, updateAlbum: save, deleteAlbum: remove,
    };
  };
  return { getRadarrClient: client, getSonarrClient: client, getLidarrClient: client };
});
vi.mock('@/lib/file-audit', () => ({ runWithOperationAudit: async (_input: unknown, op: () => Promise<unknown>) => op() }));
vi.mock('@/lib/cache/tagged-library', () => ({ invalidateTaggedLibrary: vi.fn() }));

import * as movie from '@/app/api/radarr/[id]/route';
import * as series from '@/app/api/sonarr/[id]/route';
import * as artist from '@/app/api/lidarr/[id]/route';
import * as album from '@/app/api/lidarr/album/[albumId]/route';

type Handler = (request: NextRequest, context: { params: Promise<{ id: string; albumId: string }> }) => Promise<Response>;
const params = { params: Promise.resolve({ id: '5', albumId: '5' }) };
const request = (method: string, query = '', body?: unknown) =>
  new NextRequest(`http://localhost/item${query}`, { method, body: body ? JSON.stringify(body) : undefined });

beforeEach(() => {
  mocks.defaultId = 'one';
  mocks.calls = [];
});

describe.each([['movie', movie], ['series', series], ['artist', artist], ['album', album]] as const)('%s opened without an instance', (_name, route) => {
  const GET = route.GET as unknown as Handler;
  const PUT = route.PUT as unknown as Handler;
  const DELETE = route.DELETE as unknown as Handler;

  it('is told which instance answered, and deletes there after the default changed', async () => {
    const item = await (await GET(request('GET'), params)).json();
    expect(item).toMatchObject({ title: 'Item of one', instanceId: 'one' });
    mocks.defaultId = 'two';
    await DELETE(request('DELETE', `?instanceId=${item.instanceId}`), params);
    expect(mocks.calls).toEqual([{ instance: 'one', call: 'delete' }]);
  });

  it('saves back to that instance, without sending the app our field', async () => {
    const item = await (await GET(request('GET'), params)).json();
    mocks.defaultId = 'two';
    const saved = await (await PUT(request('PUT', '', { ...item, monitored: false }), params)).json();
    expect(mocks.calls).toHaveLength(1);
    expect(mocks.calls[0].instance).toBe('one');
    expect(JSON.stringify(mocks.calls[0].body)).not.toContain('instanceId');
    expect(saved).toMatchObject({ monitored: false, instanceId: 'one' });
  });

  it('goes by the instance the request names over the one in the body', async () => {
    await PUT(request('PUT', '?instanceId=two', { id: 5, instanceId: 'one' }), params);
    expect(mocks.calls[0].instance).toBe('two');
  });
});

it('every page that can change an item pins its instance, and no delete relies on the address alone', () => {
  const root = path.join(process.cwd(), 'src/app/(app)');
  const pages = ['movies/[id]', 'series/[id]', 'music/[id]', 'music/album'].flatMap((dir) =>
    readdirSync(path.join(root, dir), { recursive: true, encoding: 'utf8' })
      .filter((file) => /\.tsx?$/.test(file) && !file.includes('.test.'))
      .map((file) => path.join(root, dir, file)));
  const changing = pages.filter((file) => /useSearchParams\(\)\.get\('instance'\)/.test(readFileSync(file, 'utf8')) && /arrMutationFetch|useMutation|withInstanceQuery/.test(readFileSync(file, 'utf8')));
  expect(changing.length).toBeGreaterThanOrEqual(10);
  expect(changing.filter((file) => !/usePinInstance\(/.test(readFileSync(file, 'utf8'))).map((file) => path.relative(root, file))).toEqual([]);
  const deletes = pages.flatMap((file) =>
    [...readFileSync(file, 'utf8').matchAll(/(?:arrMutationFetch|fetch)\((?:(?!Fetch\(|fetch\()[\s\S]){0,300}?method: 'DELETE'/g)]
      .map((match) => ({ file: path.relative(root, file), sent: match[0] })));
  expect(deletes).toHaveLength(7);
  expect(deletes.filter(({ sent }) => !/instance \?\? \w+\??\.instanceId/.test(sent))).toEqual([]);
});
