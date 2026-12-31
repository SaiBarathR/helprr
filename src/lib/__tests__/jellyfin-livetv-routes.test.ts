import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

// Jellyfin applies its Live TV policy only on /LiveTv routes called with the
// user's own token; Helprr lists with the admin key and its media routes serve a
// channel to anyone, so these routes enforce the policy themselves.
const mocks = vi.hoisted(() => ({
  auth: vi.fn(), liveTv: vi.fn(), itemAccess: vi.fn(),
  channels: vi.fn(), programs: vi.fn(), recordings: vi.fn(), catalogItems: vi.fn(),
  getItem: vi.fn(), playbackInfo: vi.fn(), streamInfo: vi.fn(), bind: vi.fn(), belongs: vi.fn(), bindSession: vi.fn(), opened: vi.fn(), closeLive: vi.fn(),
}));
vi.mock('@/lib/jellyfin-playback/live-stream-binding', () => ({ bindLiveStream: mocks.bind, liveStreamBelongsTo: mocks.belongs, bindPlaySession: mocks.bindSession, noteLiveStreamOpened: mocks.opened }));
vi.mock('@/lib/auth', () => ({ requireUserCapability: mocks.auth }));
vi.mock('@/lib/service-helpers', () => ({
  JellyfinNotLinkedError: class JellyfinNotLinkedError extends Error {},
  getJellyfinClientForUser: async () => {
    const client = {
      getLiveTvChannels: mocks.channels,
      getLiveTvPrograms: mocks.programs,
      getLiveTvRecordings: mocks.recordings,
      getCatalogItems: mocks.catalogItems,
      getItem: mocks.getItem,
      withReadSignal: () => client,
    };
    return client;
  },
  getJellyfinPlaybackContext: async () => ({ client: { getItem: mocks.getItem, getPlaybackInfo: mocks.playbackInfo, closeLiveStream: mocks.closeLive } }),
}));
vi.mock('@/lib/jellyfin-playback/item-access', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/jellyfin-playback/item-access')>()),
  canUserAccessLiveTv: mocks.liveTv,
  liveTvAccess: mocks.liveTv,
  canUserAccessItem: mocks.itemAccess,
  itemAccess: mocks.itemAccess,
}));
vi.mock('@/lib/jellyfin-playback/stream-info', () => ({ buildHelprrStreamInfo: () => mocks.streamInfo() }));

const { GET: liveGet } = await import('@/app/api/jellyfin/catalog/live/route');
const { GET: searchGet } = await import('@/app/api/jellyfin/catalog/search/route');
const { POST: infoPost } = await import('@/app/api/jellyfin/stream/info/route');
const { GET: itemsGet } = await import('@/app/api/jellyfin/catalog/items/route');
const { GET: itemGet } = await import('@/app/api/jellyfin/catalog/items/[itemId]/route');

beforeEach(() => {
  vi.clearAllMocks();
  mocks.auth.mockResolvedValue({ ok: true, user: { id: 'member', role: 'member', jellyfinUserId: 'jf-1' } });
  mocks.channels.mockResolvedValue({ Items: [{ Id: 'ch-1', Type: 'TvChannel' }] });
  mocks.programs.mockResolvedValue({ Items: [{ Id: 'p-1', Type: 'Program' }] });
  mocks.recordings.mockResolvedValue({ Items: [] });
  mocks.catalogItems.mockResolvedValue({ Items: [], TotalRecordCount: 0 });
  mocks.getItem.mockResolvedValue({ Id: 'ch-1', Type: 'TvChannel' });
  mocks.playbackInfo.mockResolvedValue({ MediaSources: [] });
  mocks.streamInfo.mockReturnValue({ ok: true });
});

describe('Live TV listing', () => {
  it('is empty for an account without Live TV, and asks Jellyfin for nothing', async () => {
    mocks.liveTv.mockResolvedValue(false);
    const res = await liveGet(new NextRequest('http://helprr.test/api/jellyfin/catalog/live'));
    expect(await res.json()).toEqual({ linked: true, liveTvAccess: false, channels: [], programs: [], recordings: [] });
    expect(mocks.channels).not.toHaveBeenCalled();
    expect(mocks.programs).not.toHaveBeenCalled();
  });

  it('reports a policy read that failed as an error, not as Live TV switched off', async () => {
    mocks.liveTv.mockRejectedValue(new Error('jellyfin down'));
    const res = await liveGet(new NextRequest('http://helprr.test/api/jellyfin/catalog/live'));
    expect(res.status).toBe(500);
    expect((await res.json()).liveTvAccess).toBeUndefined();
  });

  it('lists channels for an account with Live TV', async () => {
    mocks.liveTv.mockResolvedValue(true);
    const body = await (await liveGet(new NextRequest('http://helprr.test/api/jellyfin/catalog/live'))).json();
    expect(body.channels).toEqual([{ Id: 'ch-1', Type: 'TvChannel' }]);
  });

  it('gives every channel its next shows, however many another channel has', async () => {
    mocks.liveTv.mockResolvedValue(true);
    const show = (ChannelId: string, n: number) => ({
      Id: `${ChannelId}-${n}`, Name: `Show ${n}`, Type: 'Program', ChannelId, Overview: 'Long text',
      StartDate: new Date(n * 300_000).toISOString(), EndDate: new Date((n + 1) * 300_000).toISOString(),
    });
    // Like Jellyfin: soonest first, cut at the limit that was asked for.
    const guide = [...Array.from({ length: 500 }, (_, n) => show('busy', n)), show('calm', 600), show('calm', 700)];
    mocks.programs.mockImplementation(async (params: { Limit: number }) => ({ Items: guide.slice(0, params.Limit) }));
    const body = await (await liveGet(new NextRequest('http://helprr.test/api/jellyfin/catalog/live'))).json();
    expect(body.programs.map((program: { Id: string }) => program.Id)).toEqual(['busy-0', 'busy-1', 'busy-2', 'busy-3', 'calm-600', 'calm-700']);
    expect(body.programs[0].Overview).toBeUndefined();
    const asked = mocks.programs.mock.calls[0][0];
    expect(asked).toMatchObject({ HasAired: false, SortBy: 'StartDate', EnableImages: false });
    expect(Date.parse(asked.MaxStartDate)).toBeGreaterThan(Date.now());
  });
});

describe('Jellyfin search', () => {
  const search = (query: string) => searchGet(new NextRequest(`http://helprr.test/api/jellyfin/catalog/search?${query}`));

  it('drops channels from the default search for an account without Live TV', async () => {
    mocks.liveTv.mockResolvedValue(false);
    await search('q=news');
    const types = mocks.catalogItems.mock.calls[0][0].IncludeItemTypes as string;
    expect(types.split(',')).not.toContain('LiveTvChannel');
    expect(types.split(',')).toContain('Movie');
  });

  it('answers a channels-only search with nothing for that account', async () => {
    mocks.liveTv.mockResolvedValue(false);
    const body = await (await search('q=news&includeItemTypes=LiveTvChannel')).json();
    expect(body.items).toEqual([]);
    expect(mocks.catalogItems).not.toHaveBeenCalled();
  });

  it('cannot be steered past the check with spaces or empty entries', async () => {
    mocks.liveTv.mockResolvedValue(false);
    const body = await (await search('q=news&includeItemTypes=%20LiveTvChannel,')).json();
    expect(body.items).toEqual([]);
    expect(mocks.catalogItems).not.toHaveBeenCalled();
    await search('q=news&includeItemTypes=Movie,%20LiveTvChannel');
    expect(mocks.catalogItems.mock.calls[0][0].IncludeItemTypes).toBe('Movie');
  });

  it('drops a channel that comes back anyway', async () => {
    mocks.liveTv.mockResolvedValue(false);
    mocks.catalogItems.mockResolvedValue({ Items: [{ Id: 'm1', Type: 'Movie' }, { Id: 'ch-1', Type: 'TvChannel' }], TotalRecordCount: 2 });
    const body = await (await search('q=news&includeItemTypes=Movie')).json();
    expect(body.items).toEqual([{ Id: 'm1', Type: 'Movie' }]);
    expect(body.total).toBe(1);
  });

  it('keeps channels for an account with Live TV, and skips the check when none are asked for', async () => {
    mocks.liveTv.mockResolvedValue(true);
    await search('q=news');
    expect(mocks.catalogItems.mock.calls[0][0].IncludeItemTypes).toContain('LiveTvChannel');
    mocks.liveTv.mockClear();
    await search('q=news&includeItemTypes=Movie,Series');
    expect(mocks.liveTv).not.toHaveBeenCalled();
  });
});

describe('Catalog items and item detail', () => {
  it('does not list a channel to an account without Live TV, even by id', async () => {
    mocks.liveTv.mockResolvedValue(false);
    mocks.catalogItems.mockResolvedValue({ Items: [{ Id: 'ch-1', Type: 'TvChannel' }], TotalRecordCount: 1 });
    const body = await (await itemsGet(new NextRequest('http://helprr.test/api/jellyfin/catalog/items?ids=ch-1'))).json();
    expect(body.items).toEqual([]);
    expect(body.total).toBe(0);
  });

  it('drops a channel from a collection\'s children for that account', async () => {
    mocks.liveTv.mockResolvedValue(false);
    mocks.getItem.mockResolvedValue({ Id: 'b0c5e7', Type: 'BoxSet' });
    mocks.catalogItems.mockResolvedValue({ Items: [{ Id: 'm1', Type: 'Movie' }, { Id: 'ch-1', Type: 'TvChannel' }] });
    const res = await itemGet(new NextRequest('http://helprr.test/api/jellyfin/catalog/items/b0c5e7?expand=children'), { params: Promise.resolve({ itemId: 'b0c5e7' }) });
    expect((await res.json()).children).toEqual([{ Id: 'm1', Type: 'Movie' }]);
  });

  it('answers a channel\'s detail with 404 for that account, and leaves films alone', async () => {
    mocks.liveTv.mockResolvedValue(false);
    const detail = (id: string) => itemGet(new NextRequest(`http://helprr.test/api/jellyfin/catalog/items/${id}?expand=none`), { params: Promise.resolve({ itemId: id }) });
    expect((await detail('abc123')).status).toBe(404);
    mocks.getItem.mockResolvedValue({ Id: 'def456', Type: 'Movie' });
    expect((await detail('def456')).status).toBe(200);
  });
});

describe('Playback negotiation', () => {
  const profile = { DirectPlayProfiles: [], TranscodingProfiles: [], SubtitleProfiles: [] };
  const negotiate = () => infoPost(new NextRequest('http://helprr.test/api/jellyfin/stream/info', {
    method: 'POST',
    body: JSON.stringify({ itemId: 'abcdef0123', deviceId: 'device-1', deviceProfile: profile }),
  }));

  it('refuses an item the access check denies before opening any stream', async () => {
    mocks.itemAccess.mockResolvedValue(false);
    expect((await negotiate()).status).toBe(404);
    expect(mocks.playbackInfo).not.toHaveBeenCalled();
    expect(mocks.itemAccess).toHaveBeenCalledWith(expect.objectContaining({ id: 'member' }), 'abcdef0123');
  });

  it('reports an access check that could not run as a failure to start, not a missing item', async () => {
    mocks.itemAccess.mockRejectedValue(new Error('jellyfin down'));
    expect((await negotiate()).status).toBe(500);
    expect(mocks.playbackInfo).not.toHaveBeenCalled();
  });

  it('negotiates an item the access check allows', async () => {
    mocks.itemAccess.mockResolvedValue(true);
    expect((await negotiate()).status).toBe(200);
    expect(mocks.playbackInfo).toHaveBeenCalledTimes(1);
  });

  it('binds a live stream it opens to the user and item', async () => {
    mocks.itemAccess.mockResolvedValue(true);
    mocks.streamInfo.mockReturnValue({ ok: true, playSessionId: 'session-1', liveStreamId: 'ls-1' });
    expect((await negotiate()).status).toBe(200);
    expect(mocks.opened).toHaveBeenCalledWith('member', 'session-1', 'ls-1');
    expect(mocks.closeLive).not.toHaveBeenCalled();
    expect(mocks.bind).toHaveBeenCalledWith('member', 'ls-1', 'abcdef0123');
  });

  describe('hands a channel it opened back to Jellyfin', () => {
    beforeEach(() => {
      mocks.itemAccess.mockResolvedValue(true);
      mocks.playbackInfo.mockResolvedValue({ MediaSources: [{ Id: 'source', LiveStreamId: 'ls-1' }] });
    });
    const expectClosed = () => {
      expect(mocks.closeLive).toHaveBeenCalledExactlyOnceWith('ls-1', 'device-1', 'Helprr');
      expect(mocks.opened).not.toHaveBeenCalled();
    };

    it('when the viewer left while it was opening', async () => {
      const left = new AbortController();
      mocks.playbackInfo.mockImplementation(async () => {
        left.abort();
        return { MediaSources: [{ Id: 'source', LiveStreamId: 'ls-1' }] };
      });
      await infoPost(new NextRequest('http://helprr.test/api/jellyfin/stream/info', {
        method: 'POST', signal: left.signal,
        body: JSON.stringify({ itemId: 'abcdef0123', deviceId: 'device-1', deviceProfile: profile }),
      }));
      expectClosed();
    });

    it('when the channel itself could not be read', async () => {
      mocks.getItem.mockRejectedValue(new Error('jellyfin busy'));
      expect((await negotiate()).status).toBe(500);
      expectClosed();
    });

    it('when the device cannot play it', async () => {
      mocks.streamInfo.mockReturnValue({ error: 'NoCompatibleStream' });
      expect((await negotiate()).status).toBe(409);
      expectClosed();
    });
  });

  it('binds the play session it hands out to the user and item', async () => {
    mocks.itemAccess.mockResolvedValue(true);
    mocks.streamInfo.mockReturnValue({ ok: true, playSessionId: 'session-1' });
    expect((await negotiate()).status).toBe(200);
    expect(mocks.bindSession).toHaveBeenCalledWith('member', 'session-1', 'abcdef0123');
  });

  it('refuses a live stream id that was not opened for this user and item', async () => {
    mocks.itemAccess.mockResolvedValue(true);
    mocks.belongs.mockResolvedValue(false);
    const res = await infoPost(new NextRequest('http://helprr.test/api/jellyfin/stream/info', {
      method: 'POST',
      body: JSON.stringify({ itemId: 'abcdef0123', deviceId: 'device-1', deviceProfile: profile, liveStreamId: 'ls-channel' }),
    }));
    expect(res.status).toBe(404);
    expect(mocks.belongs).toHaveBeenCalledWith('member', 'ls-channel', 'abcdef0123');
    expect(mocks.playbackInfo).not.toHaveBeenCalled();
  });
});
