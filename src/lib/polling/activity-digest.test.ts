import { beforeEach, describe, expect, it, vi } from 'vitest';

// The activity digest names shows, films and albums and counts their apps'
// events. Someone who may not see one of those libraries gets a digest built
// without its rows; the full one is marked with every app it names, so only
// those who may see them all receive it.

const mocks = vi.hoisted(() => ({
  rows: [] as unknown[],
  users: [] as unknown[],
  sentKeys: new Set<string>(),
  sent: [] as Array<{ title: string; body: string; dedupeKey?: string; userIds?: string[]; metadata?: Record<string, unknown> }>,
  findUsers: vi.fn(),
  failKey: '',
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    notificationHistory: {
      findFirst: vi.fn(async ({ where }: { where: { dedupeKey: string } }) => (mocks.sentKeys.has(where.dedupeKey) ? { id: 'x' } : null)),
      findMany: vi.fn(async () => mocks.rows),
    },
    user: { findMany: mocks.findUsers },
  },
}));
vi.mock('./shared', () => ({
  notifyAndLog: vi.fn(async (event: (typeof mocks.sent)[number]) => {
    if (event.dedupeKey === mocks.failKey) return null; // as notifyAndLog when the row could not be written
    mocks.sent.push(event);
    mocks.sentKeys.add(event.dedupeKey!);
    return 1;
  }),
}));
vi.mock('@/lib/logger', () => ({ logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { checkActivityDigest } from './activity-digest';

const NOW = new Date('2026-11-13T09:00:00Z');
const context = {
  startedAtMs: NOW.getTime(),
  getSettings: async () => ({ activityDigestMode: 'daily', activityDigestHour: 8, activityDigestDayOfWeek: 1, timeZone: 'UTC' }),
} as never;
const row = (eventType: string, body: string, source: string, extra: Record<string, unknown> = {}) => ({
  eventType, body, metadata: { source, ...extra }, createdAt: new Date('2026-11-12T12:00:00Z'),
});
const SONARR_ROWS = [row('imported', 'Severance S02E01', 'sonarr'), row('grabbed', 'Film.2026', 'radarr')];
const LIDARR_ROWS = [
  row('imported', 'Mock Artist - Secret Album', 'lidarr', { groupCount: 3 }),
  row('upcomingPremiere', 'Mock Artist - Next Album', 'lidarr'),
];

beforeEach(() => {
  mocks.sent = [];
  mocks.sentKeys = new Set();
  mocks.failKey = '';
  mocks.findUsers.mockReset().mockImplementation(async () => mocks.users);
  mocks.users = [
    { id: 'admin', role: 'admin', template: 'admin', permissions: {} },
    { id: 'member', role: 'member', template: 'member', permissions: {} },
    { id: 'no-music', role: 'member', template: 'member', permissions: { 'music.view': false } },
  ];
});

describe('activity digest and the music library', () => {
  it('sends one unmarked digest to everyone when nothing came from Sonarr, Radarr or Lidarr', async () => {
    mocks.rows = [row('torrentCompleted', 'C', 'qbittorrent')];
    await checkActivityDigest(context);
    expect(mocks.sent).toHaveLength(1);
    expect(mocks.sent[0].userIds).toBeUndefined();
    expect(mocks.sent[0].metadata).not.toHaveProperty('includesSources');
    expect(mocks.findUsers).not.toHaveBeenCalled();
  });

  it('marks the full digest for music.view, and sends the others one without Lidarr', async () => {
    mocks.rows = [...LIDARR_ROWS, ...SONARR_ROWS];
    await checkActivityDigest(context);

    const [withoutMusic, full] = mocks.sent;
    expect(mocks.sent).toHaveLength(2);

    expect(full.dedupeKey).toBe('activity-digest-daily-2026-11-13');
    expect(full.userIds).toBeUndefined();
    expect(full.metadata).toMatchObject({ includesSources: ['sonarr', 'radarr', 'lidarr'], sourceCounts: { lidarr: 4, sonarr: 1, radarr: 1 } });
    expect(full.body).toContain('Mock Artist - Secret Album');
    expect(full.body).toContain('4 Lidarr');

    expect(withoutMusic.dedupeKey).toBe('activity-digest-daily-2026-11-13-without-music');
    expect(withoutMusic.userIds).toEqual(['no-music']);
    expect(withoutMusic.metadata).toMatchObject({ audience: 'without-music', includesSources: ['sonarr', 'radarr'] });
    expect(withoutMusic.metadata).toMatchObject({ eventCount: 2, sourceCounts: { sonarr: 1, radarr: 1 } });
    expect(withoutMusic.body).not.toMatch(/Mock Artist|Lidarr|lidarr/);
    expect(withoutMusic.body).toBe('1 import · 1 download started. Severance S02E01. via 1 Sonarr, 1 Radarr');
  });

  it('sends no second digest when everyone may see music, or when only Lidarr happened', async () => {
    mocks.rows = [...LIDARR_ROWS, ...SONARR_ROWS];
    mocks.users = mocks.users.slice(0, 2);
    await checkActivityDigest(context);
    expect(mocks.sent.map((e) => e.dedupeKey)).toEqual(['activity-digest-daily-2026-11-13']);

    mocks.sent = [];
    mocks.sentKeys.clear();
    mocks.users = [{ id: 'no-music', role: 'member', template: 'member', permissions: { 'music.view': false } }];
    mocks.rows = LIDARR_ROWS;
    await checkActivityDigest(context);
    expect(mocks.sent.map((e) => e.dedupeKey)).toEqual(['activity-digest-daily-2026-11-13']);
  });

  it('sends the digest without Lidarr once, even when the full one is retried', async () => {
    mocks.rows = [...LIDARR_ROWS, ...SONARR_ROWS];
    mocks.sentKeys.add('activity-digest-daily-2026-11-13-without-music');
    await checkActivityDigest(context);
    expect(mocks.sent.map((e) => e.dedupeKey)).toEqual(['activity-digest-daily-2026-11-13']);
  });

  it('sends each group of people the digest without the libraries they may not see', async () => {
    const without = (id: string, ...caps: string[]) => ({ id, role: 'member', template: 'member', permissions: Object.fromEntries(caps.map((cap) => [cap, false])) });
    mocks.rows = [...LIDARR_ROWS, ...SONARR_ROWS, row('torrentCompleted', 'C', 'qbittorrent')];
    mocks.users = [
      { id: 'admin', role: 'admin', template: 'admin', permissions: { 'movies.view': false } },
      { id: 'member', role: 'member', template: 'member', permissions: {} },
      without('no-films-1', 'movies.view'),
      without('no-films-2', 'movies.view'),
      without('no-series-music', 'series.view', 'music.view'),
      without('none', 'series.view', 'movies.view', 'music.view'),
    ];
    await checkActivityDigest(context);

    const key = 'activity-digest-daily-2026-11-13';
    expect(mocks.sent.map((e) => [e.dedupeKey, e.userIds, e.metadata?.sourceCounts])).toEqual([
      [`${key}-without-movies`, ['no-films-1', 'no-films-2'], { sonarr: 1, lidarr: 4, qbittorrent: 1 }],
      [`${key}-without-series-music`, ['no-series-music'], { radarr: 1, qbittorrent: 1 }],
      [`${key}-without-series-movies-music`, ['none'], { qbittorrent: 1 }],
      [key, undefined, { sonarr: 1, radarr: 1, lidarr: 4, qbittorrent: 1 }],
    ]);
  });

  it('leaves admin-only events, such as someone else watching, out of the digest members get', async () => {
    const playback = row('jellyfinPlaybackStart', 'Ann is watching Dune', 'jellyfin');
    mocks.rows = [...LIDARR_ROWS, playback, row('torrentCompleted', 'C', 'qbittorrent')];
    await checkActivityDigest(context);

    const key = 'activity-digest-daily-2026-11-13';
    expect(mocks.sent.map((e) => [e.dedupeKey, e.userIds, e.metadata?.sourceCounts])).toEqual([
      [`${key}-without-admin-events`, ['member'], { lidarr: 4, qbittorrent: 1 }],
      [`${key}-without-music-admin-events`, ['no-music'], { qbittorrent: 1 }],
      [key, undefined, { lidarr: 4, jellyfin: 1, qbittorrent: 1 }],
    ]);
    for (const partial of mocks.sent.slice(0, 2)) {
      expect(partial.body).not.toMatch(/Jellyfin|Ann|Dune/);
      expect(partial.metadata).not.toHaveProperty('includesAdminEvents');
    }
    expect(mocks.sent[2].body).toContain('1 Jellyfin');
    expect(mocks.sent[2].metadata).toMatchObject({ includesAdminEvents: true });
  });

  it('leaves health alerts out for people who may not receive them', async () => {
    mocks.rows = [row('healthWarning', 'Unable to reach qBittorrent (10.0.0.9:8080)', 'sonarr'), row('serviceDown', 'Radarr is down', 'service-health'), row('imported', 'Severance S02E01', 'sonarr')];
    mocks.users.push({ id: 'with-health', role: 'member', template: 'member', permissions: { 'notify.health': true } });
    await checkActivityDigest(context);

    const key = 'activity-digest-daily-2026-11-13';
    expect(mocks.sent.map((e) => [e.dedupeKey, e.userIds, e.metadata?.eventCount, e.metadata?.includesHealth])).toEqual([
      [`${key}-without-health`, ['member', 'no-music'], 1, undefined],
      [key, undefined, 3, true],
    ]);
    expect(mocks.sent[0].body).toBe('1 import. Severance S02E01. via 1 Sonarr');
  });

  it('sends members no digest when only admin-only events happened', async () => {
    mocks.rows = [row('jellyfinPlaybackStart', 'Ann is watching Dune', 'jellyfin')];
    await checkActivityDigest(context);
    expect(mocks.sent.map((e) => [e.dedupeKey, e.metadata?.includesAdminEvents])).toEqual([['activity-digest-daily-2026-11-13', true]]);
  });

  it('tries a digest that could not be sent again, and sends each only once', async () => {
    const key = 'activity-digest-daily-2026-11-13';
    mocks.rows = [...LIDARR_ROWS, row('jellyfinPlaybackStart', 'Ann is watching Dune', 'jellyfin'), row('torrentCompleted', 'C', 'qbittorrent')];
    // The full digest's row ends the window, so it waits for the members' one.
    mocks.failKey = `${key}-without-admin-events`;
    await checkActivityDigest(context);
    expect(mocks.sent.map((e) => e.dedupeKey)).toEqual([`${key}-without-music-admin-events`]);

    mocks.failKey = '';
    await checkActivityDigest(context);
    await checkActivityDigest(context);
    expect(mocks.sent.map((e) => e.dedupeKey)).toEqual([`${key}-without-music-admin-events`, `${key}-without-admin-events`, key]);
  });

  it('does not build a separate digest for a library nothing happened in', async () => {
    mocks.rows = [SONARR_ROWS[0]];
    await checkActivityDigest(context); // 'no-music' may see everything it names
    expect(mocks.sent.map((e) => e.dedupeKey)).toEqual(['activity-digest-daily-2026-11-13']);
  });
});
