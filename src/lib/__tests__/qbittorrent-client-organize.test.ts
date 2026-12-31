import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { QBittorrentClient } from '@/lib/qbittorrent-client';

// A stand-in qBittorrent that records what Helprr sends to each endpoint.
describe('qBittorrent location, tag and queue calls', () => {
  let server: http.Server;
  let client: QBittorrentClient;
  let requests: { method: string; path: string; body: Record<string, string> }[];
  let preferences: Record<string, unknown>;
  let torrents: Record<string, unknown>[];

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (chunk) => { raw += chunk; });
      req.on('end', () => {
        if (req.url === '/api/v2/auth/login') {
          res.writeHead(200, { 'content-type': 'text/plain', 'set-cookie': 'SID=abc; path=/' });
          return res.end('Ok.');
        }
        requests.push({ method: req.method!, path: req.url!, body: Object.fromEntries(new URLSearchParams(raw)) });
        res.writeHead(200, { 'content-type': 'application/json' });
        if (req.url === '/api/v2/torrents/tags') return res.end(JSON.stringify(['4k', 'movies']));
        if (req.url === '/api/v2/app/preferences') return res.end(JSON.stringify(preferences));
        if (req.url!.startsWith('/api/v2/torrents/info')) return res.end(JSON.stringify(torrents));
        res.end('');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    client = new QBittorrentClient(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, 'pw', 'admin');
  });
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));
  beforeEach(() => {
    requests = [];
    torrents = [{ hash: 'aaa' }, { hash: 'bbb' }];
    preferences = { queueing_enabled: true, save_path: '/downloads' };
  });

  it('moves torrents with setLocation', async () => {
    await client.setLocation('aaa|bbb', '/downloads/movies');
    expect(requests).toEqual([
      { method: 'POST', path: '/api/v2/torrents/setLocation', body: { hashes: 'aaa|bbb', location: '/downloads/movies' } },
    ]);
  });

  it('joins tags with commas for addTags and removeTags', async () => {
    await client.addTags('aaa', ['4k', 'new tag']);
    await client.removeTags('aaa|bbb', ['movies']);
    expect(requests).toEqual([
      { method: 'POST', path: '/api/v2/torrents/addTags', body: { hashes: 'aaa', tags: '4k,new tag' } },
      { method: 'POST', path: '/api/v2/torrents/removeTags', body: { hashes: 'aaa|bbb', tags: 'movies' } },
    ]);
  });

  it('never sends removeTags without a tag, which would clear every tag', async () => {
    await expect(client.removeTags('aaa', [])).rejects.toThrow();
    expect(requests).toEqual([]);
  });

  it('creates and deletes tags joined with commas, never with an empty list', async () => {
    await client.createTags(['4k', 'new']);
    await client.deleteTags(['old']);
    expect(requests).toEqual([
      { method: 'POST', path: '/api/v2/torrents/createTags', body: { tags: '4k,new' } },
      { method: 'POST', path: '/api/v2/torrents/deleteTags', body: { tags: 'old' } },
    ]);
    await expect(client.createTags([])).rejects.toThrow();
    await expect(client.deleteTags([])).rejects.toThrow();
    expect(requests).toHaveLength(2);
  });

  const shareRequests = () => requests.filter(({ path }) => path === '/api/v2/torrents/setShareLimits').map(({ body }) => body);
  const LIMITS = { ratioLimit: '1.5', seedingTimeLimit: '120', inactiveSeedingTimeLimit: '-2' };

  it('sends all three share limits in one request to a version without a limit action', async () => {
    await client.setShareLimits('aaa|bbb', 1.5, 120, -2);
    expect(shareRequests()).toEqual([{ hashes: 'aaa|bbb', ...LIMITS }]);
  });

  it('sets every torrent for "all", which torrents/info does not know', async () => {
    await client.setShareLimits('all', 1.5, 120, -2);
    expect(requests[0].path).toBe('/api/v2/torrents/info');
    expect(shareRequests()).toEqual([{ hashes: 'aaa|bbb', ...LIMITS }]);
  });

  it("sends each torrent's own limit action and mode back, which newer versions require", async () => {
    torrents = [
      { hash: 'aaa', share_limit_action: 'Remove', share_limits_mode: 'MatchAll' },
      { hash: 'bbb', share_limit_action: 'Default', share_limits_mode: 'Default' },
      { hash: 'ccc', share_limit_action: 'Remove', share_limits_mode: 'MatchAll' },
    ];
    await client.setShareLimits('aaa|bbb|ccc', 1.5, 120, -2);
    expect(shareRequests()).toEqual([
      { hashes: 'aaa|ccc', ...LIMITS, shareLimitAction: 'Remove', shareLimitsMode: 'MatchAll' },
      { hashes: 'bbb', ...LIMITS, shareLimitAction: 'Default', shareLimitsMode: 'Default' },
    ]);
  });

  it('names the tracker to edit as older and newer versions do', async () => {
    await client.editTracker('aaa', 'http://t/a', 'http://t/b');
    expect(requests[0].body).toEqual({ hash: 'aaa', origUrl: 'http://t/a', url: 'http://t/a', newUrl: 'http://t/b' });
  });

  it('reads the tag list', async () => {
    await expect(client.getTags()).resolves.toEqual(['4k', 'movies']);
  });

  it('reads whether queueing is on from the preferences', async () => {
    await expect(client.isQueueingEnabled()).resolves.toBe(true);
    preferences = { queueing_enabled: false };
    await expect(client.isQueueingEnabled()).resolves.toBe(false);
    preferences = {};
    await expect(client.isQueueingEnabled()).resolves.toBe(false);
  });

  it.each(['topPrio', 'increasePrio', 'decreasePrio', 'bottomPrio'] as const)('posts %s for a queue move', async (move) => {
    await client.moveInQueue('aaa|bbb', move);
    expect(requests).toEqual([{ method: 'POST', path: `/api/v2/torrents/${move}`, body: { hashes: 'aaa|bbb' } }]);
  });

  it('reads the four speed limits from the preferences and nothing else', async () => {
    preferences = {
      dl_limit: 1_048_576, up_limit: 524_288, alt_dl_limit: 51_200, alt_up_limit: 20_480,
      web_ui_password: 'secret', proxy_password: 'secret',
    };
    await expect(client.getSpeedLimits()).resolves.toEqual({
      dl_limit: 1_048_576, up_limit: 524_288, alt_dl_limit: 51_200, alt_up_limit: 20_480,
    });
    preferences = { dl_limit: 0, up_limit: 0, alt_dl_limit: 0 };
    await expect(client.getSpeedLimits()).rejects.toThrow();
  });

  it('writes speed limits through setPreferences with only the allowed keys', async () => {
    await client.setSpeedLimits({ alt_dl_limit: 2_097_152, web_ui_password: 'pwned', autorun_program: 'x' } as never);
    expect(requests).toEqual([
      { method: 'POST', path: '/api/v2/app/setPreferences', body: { json: '{"alt_dl_limit":2097152}' } },
    ]);
    await expect(client.setSpeedLimits({ web_ui_password: 'pwned' } as never)).rejects.toThrow();
    expect(requests).toHaveLength(1);
  });
  it('creates, edits and removes categories', async () => {
    await client.createCategory('anime', '');
    await client.removeCategories(['tv', '../escape']);
    expect(requests).toEqual([
      { method: 'POST', path: '/api/v2/torrents/createCategory', body: { category: 'anime', savePath: '' } },
      { method: 'POST', path: '/api/v2/torrents/removeCategories', body: { categories: 'tv\n../escape' } },
    ]);
    await expect(client.removeCategories([])).rejects.toThrow();
  });

  // qBittorrent 5 resets the download path to the global one when downloadPathEnabled is left out.
  it.each([
    ['its own download path', '/downloads/incomplete', { downloadPathEnabled: 'true', downloadPath: '/downloads/incomplete' }],
    ['no download path', false, { downloadPathEnabled: 'false' }],
    ['the global download path', null, {}],
    ['a qBittorrent without download paths', undefined, {}],
  ] as const)('sends back %s when editing a category', async (_label, downloadPath, sent) => {
    await client.editCategory('tv', '/downloads/tv', downloadPath);
    expect(requests).toEqual([
      { method: 'POST', path: '/api/v2/torrents/editCategory', body: { category: 'tv', savePath: '/downloads/tv', ...sent } },
    ]);
  });

  it('reads the subcategory mode, always on in the newer versions that no longer send it', async () => {
    expect(await client.isSubcategoriesEnabled()).toBe(true);
    preferences.use_subcategories = false;
    expect(await client.isSubcategoriesEnabled()).toBe(false);
  });
});
