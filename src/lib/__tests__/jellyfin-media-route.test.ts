import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  auth: vi.fn(), access: vi.fn(), connection: vi.fn(), token: vi.fn(), invalidate: vi.fn(), fetch: vi.fn(), liveStream: vi.fn(), playSession: vi.fn(),
  hlsPlaylist: vi.fn(), bindHls: vi.fn(),
}));
vi.mock('@/lib/jellyfin-playback/live-stream-binding', () => ({
  liveStreamBelongsTo: mocks.liveStream, playSessionBelongsTo: mocks.playSession, hlsPlaylistBelongsTo: mocks.hlsPlaylist, bindHlsPlaylist: mocks.bindHls,
}));
vi.mock('@/lib/auth', () => ({ requireUserCapability: mocks.auth }));
vi.mock('@/lib/db', () => ({ prisma: { serviceConnection: { findFirst: mocks.connection } } }));
vi.mock('@/lib/service-connection-secrets', () => ({ getConnectionHeaders: () => ({ 'X-Proxy-Auth': 'proxy' }) }));
vi.mock('@/lib/jellyfin-token', () => ({ readJellyfinToken: mocks.token, invalidateJellyfinToken: mocks.invalidate }));
vi.mock('@/lib/jellyfin-playback/item-access', () => ({ canUserAccessItem: mocks.access }));
import { GET, HEAD } from '@/app/api/jellyfin/media/[...path]/route';

const context = { params: Promise.resolve({ path: ['Videos', '0123456789abcdef0123456789abcdef', 'stream.mp4'] }) };
function request(method = 'GET') {
  return new NextRequest('http://helprr.test/api/jellyfin/media/Videos/0123456789abcdef0123456789abcdef/stream.mp4?ApiKey=attacker&api_key=legacy&MediaSourceId=source', {
    method, headers: { Authorization: 'Bearer attacker', Range: 'bytes=0-99' },
  });
}
beforeEach(() => {
  vi.clearAllMocks();
  mocks.auth.mockResolvedValue({ ok: true, user: { id: 'member', jellyfinToken: 'enc:v1:stored' } });
  mocks.access.mockResolvedValue(true);
  mocks.connection.mockResolvedValue({ url: 'http://jellyfin.test/base', apiKey: 'admin-key' });
  mocks.token.mockReturnValue('member-token');
  mocks.invalidate.mockResolvedValue(undefined);
  mocks.fetch.mockResolvedValue(new Response(null, { status: 206, headers: { 'Content-Type': 'video/mp4' } }));
  vi.stubGlobal('fetch', mocks.fetch);
});
afterEach(() => vi.unstubAllGlobals());

describe('Jellyfin 12 media authorization', () => {
  it.each([['GET', GET], ['HEAD', HEAD]] as const)('%s forwards only the member credential with legacy auth disabled', async (method, handler) => {
    const response = await handler(request(method), context);
    expect(response.status).toBe(206);
    const [url, options] = mocks.fetch.mock.calls[0];
    expect(url.toString()).toBe('http://jellyfin.test/base/Videos/0123456789abcdef0123456789abcdef/stream.mp4?MediaSourceId=source');
    expect(options.method).toBe(method);
    expect(options.headers.get('Authorization')).toBe('MediaBrowser Token="member-token"');
    expect(options.headers.has('X-Emby-Token')).toBe(false);
    expect(options.headers.get('Range')).toBe('bytes=0-99');
    expect(options.headers.get('X-Proxy-Auth')).toBe('proxy');
  });
  it('answers 502 when Jellyfin drops the connection, before its answer or in the middle of a playlist', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.fetch.mockRejectedValueOnce(new TypeError('fetch failed', { cause: Object.assign(new Error(), { code: 'ECONNREFUSED' }) }));
    expect((await GET(request(), context)).status).toBe(502);
    expect(log.mock.lastCall).toContain('ECONNREFUSED');
    const cut = new ReadableStream({ start: (controller) => controller.error(new TypeError('terminated')) });
    mocks.fetch.mockResolvedValueOnce(new Response(cut, { status: 200, headers: { 'Content-Type': 'application/x-mpegURL' } }));
    expect((await GET(request(), context)).status).toBe(502);
  });
  it('is no error when the viewer left: nothing thrown, which Next would log, and nothing written', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    log.mockClear();
    const left = new AbortController();
    mocks.fetch.mockImplementationOnce(async () => { left.abort(); throw new DOMException('aborted', 'AbortError'); });
    expect((await GET(new NextRequest(request(), { signal: left.signal }), context)).status).toBe(499);
    expect(log).not.toHaveBeenCalled();
  });
  it('does not substitute the API key for a disconnected member', async () => {
    mocks.token.mockReturnValue(null);
    expect((await GET(request(), context)).status).toBe(409);
    expect(mocks.fetch).not.toHaveBeenCalled();
  });
  it.each(['LiveStreamId', 'livestreamid'])('refuses a %s not opened for this user and item', async (name) => {
    mocks.liveStream.mockResolvedValue(false);
    const req = new NextRequest(`http://helprr.test/api/jellyfin/media/Videos/0123456789abcdef0123456789abcdef/stream.mp4?${name}=ls-channel`);
    expect((await GET(req, context)).status).toBe(404);
    expect(mocks.liveStream).toHaveBeenCalledWith('member', 'ls-channel', '0123456789abcdef0123456789abcdef');
    expect(mocks.fetch).not.toHaveBeenCalled();
    mocks.liveStream.mockResolvedValue(true);
    expect((await GET(req, context)).status).toBe(206);
  });

  it.each(['PlaySessionId', 'playsessionid'])('refuses a %s not handed out to this user for this item', async (name) => {
    // An active transcode's play session serves its media under any item's path.
    mocks.playSession.mockResolvedValue(false);
    const req = new NextRequest(`http://helprr.test/api/jellyfin/media/Videos/0123456789abcdef0123456789abcdef/stream.ts?Static=true&${name}=channel-session`);
    expect((await GET(req, context)).status).toBe(404);
    expect(mocks.playSession).toHaveBeenCalledWith('member', 'channel-session', '0123456789abcdef0123456789abcdef');
    expect(mocks.fetch).not.toHaveBeenCalled();
    mocks.playSession.mockResolvedValue(true);
    expect((await GET(req, context)).status).toBe(206);
  });

  it.each(['Params', 'params'])('refuses the packed %s parameter, which can carry a live stream id', async (name) => {
    const req = new NextRequest(`http://helprr.test/api/jellyfin/media/Videos/0123456789abcdef0123456789abcdef/stream.ts?${name}=${encodeURIComponent(';'.repeat(22) + 'ls-channel')}`);
    expect((await GET(req, context)).status).toBe(404);
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it('binds the legacy playlists a served playlist names, and serves their segments only to that user and item', async () => {
    const channel = '0123456789abcdef0123456789abcdef';
    mocks.fetch.mockResolvedValueOnce(new Response(`#EXTM3U\n#EXTINF:6,\nhls/aa11bb22/aa11bb220.ts\n`, { status: 200, headers: { 'Content-Type': 'application/x-mpegURL' } }));
    const playlist = await GET(new NextRequest(`http://helprr.test/api/jellyfin/media/videos/${channel}/live.m3u8`), { params: Promise.resolve({ path: ['videos', channel, 'live.m3u8'] }) });
    expect(await playlist.text()).toContain(`/api/jellyfin/media/videos/${channel}/hls/aa11bb22/aa11bb220.ts`);
    expect(mocks.bindHls).toHaveBeenCalledWith('member', 'aa11bb22', channel);

    const segment = (file: string) => GET(new NextRequest(`http://helprr.test/api/jellyfin/media/videos/${channel}/hls/aa11bb22/${file}`), { params: Promise.resolve({ path: ['videos', channel, 'hls', 'aa11bb22', file] }) });
    mocks.hlsPlaylist.mockResolvedValue(false);
    expect((await segment('aa11bb220.ts')).status).toBe(404);
    mocks.hlsPlaylist.mockResolvedValue(true);
    expect((await segment('aa11bb220.ts')).status).toBe(206);
    expect(mocks.hlsPlaylist).toHaveBeenCalledWith('member', 'aa11bb22', channel);
    // Jellyfin picks a segment by file name, so another playlist's file is refused even under a bound one.
    mocks.fetch.mockClear();
    expect((await segment('ffee99880.ts')).status).toBe(404);
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it('refuses an itemId query naming another item, which subtitle routes prefer to the path', async () => {
    const path = 'Videos/0123456789abcdef0123456789abcdef/0123456789abcdef0123456789abcdef/Subtitles/0/Stream.srt';
    const ctx = { params: Promise.resolve({ path: path.split('/') }) };
    const other = await GET(new NextRequest(`http://helprr.test/api/jellyfin/media/${path}?ItemId=ffffffffffffffffffffffffffffffff`), ctx);
    expect(other.status).toBe(404);
    expect(mocks.fetch).not.toHaveBeenCalled();
    const same = await GET(new NextRequest(`http://helprr.test/api/jellyfin/media/${path}?itemId=01234567-89ab-cdef-0123-456789abcdef`), ctx);
    expect(same.status).toBe(206);
  });

  it('refuses inaccessible items before sending any credentials upstream', async () => {
    mocks.access.mockResolvedValue(false);
    expect((await GET(request(), context)).status).toBe(404);
    expect(mocks.fetch).not.toHaveBeenCalled();
  });
  // Next decodes each segment once before the route sees it; the route no
  // longer decodes again. A `%` left in a segment (double-encoded input) is
  // refused rather than decoded into `..` by the upstream URL parser.
  it.each([
    [['fallbackfont', 'fonts', '%252e%252e', '%252e%252e', 'System', 'Info']],
    [['fallbackfont', 'fonts', '%2e%2e', '%2e%2e', 'System', 'Info']],
    [['Videos', '0123456789abcdef0123456789abcdef', 'Subtitles', 'a%2520b.vtt']],
    [['Videos', '0123456789abcdef0123456789abcdef', '.\t.', '.\t.', 'Users']],
  ])('refuses %j rather than forwarding it outside the allowlist', async (path) => {
    const response = await GET(request(), { params: Promise.resolve({ path }) });
    expect(response.status).toBe(404);
    expect(mocks.fetch).not.toHaveBeenCalled();
  });
  it('keeps the member signed in when Jellyfin will not serve the account now', async () => {
    mocks.fetch.mockResolvedValue(new Response(null, { status: 403 }));
    expect((await GET(request(), context)).status).toBe(403);
    expect(mocks.invalidate).not.toHaveBeenCalled();
  });

  it('invalidates a revoked member token instead of retrying with the admin key', async () => {
    mocks.fetch.mockResolvedValue(new Response(null, { status: 401 }));
    expect((await GET(request(), context)).status).toBe(409);
    expect(mocks.invalidate).toHaveBeenCalledWith('member', 'enc:v1:stored');
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
  });
  it('forwards a legitimate name with a space, encoded once, under the base path', async () => {
    const path = ['Videos', '0123456789abcdef0123456789abcdef', 'Subtitles', '0', '0', 'Main Track.vtt'];
    const response = await GET(request(), { params: Promise.resolve({ path }) });
    expect(response.status).toBe(206);
    const [url] = mocks.fetch.mock.calls[0];
    expect(new URL(url.toString()).pathname)
      .toBe('/base/Videos/0123456789abcdef0123456789abcdef/Subtitles/0/0/Main%20Track.vtt');
  });
});
