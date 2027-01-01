import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import type { PrismaClient } from '@prisma/client';

// Runs the real settings import against a disposable PostgreSQL database that
// has every migration applied:
//   SETTINGS_IMPORT_TEST_DATABASE_URL=postgresql://…/helprr_import_test npx vitest run settings-import.integration
// Every table is truncated between tests, so the database must be named
// exactly helprr_import_test.
const url = process.env.SETTINGS_IMPORT_TEST_DATABASE_URL;

type RunImport = typeof import('@/lib/settings-import/run-import');

// Only the export route asks; the import is called directly.
vi.mock('@/lib/auth', () => ({
  requireUserCapability: vi.fn(async () => ({
    ok: true,
    user: { id: 'importer-admin', username: 'importer', displayName: 'Importer', role: 'admin', status: 'active', template: 'admin', permissions: {} },
  })),
}));

// So that a route's own error reaches the test, not a plain 500.
vi.mock('@/lib/api-logger', () => ({ withApiLogging: (handler: unknown) => handler }));

const IMPORTER_ID = 'importer-admin';
const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/import-test';
const future = () => new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString();

function watchlistItem(i: number, tags: string[] = ['favourites']) {
  return {
    source: 'TMDB', externalId: String(100_000 + i), mediaType: i % 2 ? 'movie' : 'series',
    title: `Title ${i}`, year: 2000 + (i % 25), posterUrl: `https://image.tmdb.org/t/p/w342/${i}.jpg`,
    overview: 'An overview.', rating: 70, addedAt: '2026-01-01T00:00:00.000Z', reminderAt: null, tags,
  };
}

function alert(i: number, scheduleMode: 'release_relative' | 'absolute' = 'release_relative') {
  return {
    source: 'TMDB', externalId: String(200_000 + i), mediaType: 'movie', instanceId: null,
    title: `Alert ${i}`, subtitle: null, posterUrl: null, href: `/movies/${i}`,
    scheduleMode, scope: 'movie', releaseTypes: ['digital'], offsetMinutes: 60, timeZone: 'UTC',
    metadata: { movieId: i }, absoluteNotifyAt: scheduleMode === 'absolute' ? future() : null,
  };
}

function mapping(i: number, entries = 1) {
  return {
    sonarrInstanceLabel: 'Sonarr Anime', sonarrSeriesId: 1 + i, state: 'MANUAL_MATCH', matchMethod: 'manual',
    confidence: 100, seriesTitleSnapshot: `Series ${i}`, seriesYearSnapshot: 2020, seriesTvdbIdSnapshot: 300_000 + i,
    seriesTmdbIdSnapshot: null,
    entries: Array.from({ length: entries }, (_, e) => ({
      anilistMediaId: 1_000_000 + i * 10 + e, isPrimary: e === 0, order: e, source: 'manual', titleSnapshot: `Season ${e + 1}`,
    })),
  };
}

const CHANNEL = 'UCaaaaaaaaaaaaaaaaaaaaaa';
const PLAYLIST = 'PLbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const channelId = (i: number) => `UC${String(i).padStart(22, '0')}`;
const playlistId = (i: number) => `PL${String(i).padStart(32, '0')}`;

/** Every section a full admin export can carry, small. */
function fullDocument() {
  return {
    appSettings: { pollingIntervalSecs: 45, timeZone: 'Europe/Berlin', logLevel: 'info' },
    serviceConnections: [
      { type: 'SONARR', label: 'Sonarr Anime', url: 'http://sonarr:8989', apiKey: 'sonarr-key', isDefault: true },
      { type: 'QBITTORRENT', label: 'qBittorrent', url: 'http://qbit:8080', apiKey: 'qbit-password', username: 'admin' },
    ],
    notificationDevice: { deviceName: 'Phone', rules: [{ eventType: 'grabbed', enabled: true, tagFilter: null, qualityFilter: null, mutedUserFilter: null }] },
    currentDeviceEndpoint: ENDPOINT,
    cleanup: {
      queueConfig: { enabled: false, intervalMinutes: 30, ignoredDownloads: [], autoRunMode: 'disabled' },
      downloadConfig: { enabled: false, intervalMinutes: 60, ignoredDownloads: [], autoRunMode: 'disabled' },
      stallRules: [{ name: 'Stalled', enabled: true, priority: 0, maxStrikes: 3, privacyType: 'both' }],
      slowRules: [{ name: 'Slow', enabled: true, priority: 0, maxStrikes: 3, privacyType: 'both', minSpeedKbps: 50 }],
      seedingRules: [{ name: 'Seeded', enabled: true, priority: 0, categories: ['radarr'], privacyType: 'both', maxRatio: 2 }],
    },
    dashboardLayouts: {
      layouts: [{ name: 'Wall', isBuiltIn: false, slug: null, widgets: [] }],
      defaultDesktopLayoutName: null, defaultMobileLayoutName: null,
    },
    scheduledAlerts: { alerts: [alert(1), alert(2, 'absolute')] },
    watchlist: { items: [watchlistItem(1), watchlistItem(2, [])], tags: [{ name: 'favourites', color: '#ff0000' }] },
    animeMappings: { mappings: [mapping(1, 2)] },
    youtube: {
      settings: { autoDownloadEnabled: true, pollVideosSecs: 900 },
      subscriptions: [{ channelId: CHANNEL, login: 'somebody', folderName: 'somebody', displayName: 'Somebody', notifyNewVods: true }],
      playlists: [{ playlistId: PLAYLIST, title: 'Mix', notifyNewVideos: true }],
    },
    users: {
      accounts: [{
        id: 'member-1', username: 'member', displayName: 'Member', role: 'member', status: 'active', template: 'member',
        permissions: {}, jellyfinUserId: null, seerrUserId: null, settings: null, anilist: null,
        watchlist: { items: [watchlistItem(3)], tags: [] }, scheduledAlerts: [alert(3)], dashboardLayouts: [],
      }],
    },
  };
}

describe.skipIf(!url)('settings import against PostgreSQL', () => {
  let prisma: PrismaClient;
  let runImport: RunImport;

  async function reset() {
    const tables = await prisma.$queryRaw<{ tablename: string }[]>`
      SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
    await prisma.$executeRawUnsafe(`TRUNCATE ${tables.map((t) => `"${t.tablename}"`).join(', ')} RESTART IDENTITY CASCADE`);
    await prisma.user.create({ data: { id: IMPORTER_ID, username: 'importer', displayName: 'Importer', role: 'admin', template: 'admin' } });
    await prisma.pushSubscription.create({ data: { userId: IMPORTER_ID, endpoint: ENDPOINT, p256dh: 'k', auth: 'a' } });
  }

  /** Rows the import writes, per table, beyond what reset() seeds. */
  async function written() {
    const [appSettings, services, prefs, stall, layouts, alerts, watchlist, mappings, users, youtube] = await Promise.all([
      prisma.appSettings.count(), prisma.serviceConnection.count(), prisma.notificationPreference.count(),
      prisma.stallRule.count(), prisma.dashboardLayout.count(), prisma.scheduledAlert.count(),
      prisma.watchlistItem.count(), prisma.aniListSeriesMapping.count(), prisma.user.count(),
      prisma.creatorPlaylistSubscription.count(),
    ]);
    return { appSettings, services, prefs, stall, layouts, alerts, watchlist, mappings, users: users - 1, youtube };
  }

  beforeAll(async () => {
    if (new URL(url!).pathname !== '/helprr_import_test') {
      throw new Error('SETTINGS_IMPORT_TEST_DATABASE_URL must name the database helprr_import_test');
    }
    vi.stubEnv('DATABASE_URL', url!);
    ({ prisma } = await import('@/lib/db'));
    runImport = await import('@/lib/settings-import/run-import');
  });
  beforeEach(reset);
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    await prisma.$disconnect();
    vi.unstubAllEnvs();
  });

  it('restores every section of a full export, and a second import changes nothing', async () => {
    const first = await runImport.applySettingsImport(fullDocument() as never, IMPORTER_ID);
    expect(first.applied).toMatchObject({
      appSettings: true, services: ['SONARR', 'QBITTORRENT'], notificationRules: 1, cleanup: true,
      dashboardLayouts: 1, watchlistItems: 2, scheduledAlerts: 2, animeMappings: 1, users: 1,
      youtubeSubscriptions: 1, youtubePlaylists: 1,
    });
    const after = await written();
    expect(after).toEqual({ appSettings: 1, services: 2, prefs: 1, stall: 1, layouts: 1, alerts: 3, watchlist: 3, mappings: 1, users: 1, youtube: 1 });
    expect(await prisma.aniListSeriesMappingEntry.count()).toBe(2);
    expect(await prisma.scheduledAlertOccurrence.count()).toBe(1);
    expect(first.followUps.alertIds).toHaveLength(2);

    await runImport.applySettingsImport(fullDocument() as never, IMPORTER_ID);
    expect(await written()).toEqual(after);
    expect(await prisma.aniListSeriesMappingEntry.count()).toBe(2);
  });

  it('keeps both of two shared layouts with the same name, also when imported again', async () => {
    const widget = (widgetId: string) => ({ id: widgetId, widgetId, x: 0, y: 0, colSpan: 2, rowSpan: 1 });
    const doc = {
      dashboardLayouts: {
        layouts: ['stats-grid', 'upcoming'].map((id) => ({ name: 'Wall', isBuiltIn: false, slug: null, widgets: [widget(id)] })),
        defaultDesktopLayoutName: null, defaultMobileLayoutName: null,
      },
    };
    const stored = async () => (await prisma.dashboardLayout.findMany({ where: { name: 'Wall' } }))
      .map((row) => (row.widgets as { id: string }[]).map((w) => w.id).join()).sort();
    for (let run = 0; run < 2; run++) {
      await runImport.applySettingsImport(doc as never, IMPORTER_ID);
      expect(await stored()).toEqual(['stats-grid', 'upcoming']);
    }
  });

  it('writes same-named shared layouts to their own rows next to a built-in or a damaged one', async () => {
    const layout = (name: string, widgetId: string) => ({ name, isBuiltIn: false, slug: null, widgets: [{ id: widgetId, widgetId, x: 0, y: 0, colSpan: 2, rowSpan: 1 }] });
    await prisma.dashboardLayout.create({ data: { name: 'Desktop', slug: 'desktop', isBuiltIn: true, widgets: [] } });
    for (const [name, id] of [['Desktop', 'a'], ['Desktop', 'b'], ['Wall', 'c'], ['Wall', 'd']]) {
      await prisma.dashboardLayout.create({ data: { id, name, widgets: [] } });
    }
    const layouts = [layout('Desktop', 'stats-grid'), layout('Desktop', 'upcoming'), { ...layout('Wall', ''), widgets: 'damaged' }, layout('Wall', 'for-you')];
    await runImport.applySettingsImport({ dashboardLayouts: { layouts, defaultDesktopLayoutName: null, defaultMobileLayoutName: null } } as never, IMPORTER_ID);
    const rows = await prisma.dashboardLayout.findMany({ where: { isBuiltIn: false }, orderBy: { id: 'asc' } });
    expect(rows.map((row) => [row.id, (row.widgets as { id: string }[]).map((w) => w.id).join()]))
      .toEqual([['a', 'stats-grid'], ['b', 'upcoming'], ['c', ''], ['d', 'for-you']]);
  });

  it('restores Twitch settings, rules and subscriptions, and refuses a bad channel or a plain token', async () => {
    const doc = {
      twitch: {
        settings: {
          autoDownloadEnabled: true,
          defaultPolicy: { quality: '720p60', evil: true },
          keepOriginalDays: 9,
          reencodeWindowStart: '25:99',
          pinnedTools: { ytdlp: '2026.10.21', bad: '1', td: '../x' },
        },
        browserAuthToken: 'plain-token',
        subscriptions: [
          { twitchUserId: '123', login: 'somebody', displayName: 'Somebody', notifyNewVods: false, policy: { keepLatest: 5 } },
          { twitchUserId: '456', login: '../../etc', displayName: 'Bad', notifyNewVods: true },
        ],
      },
    };
    const first = await runImport.applySettingsImport(doc as never, IMPORTER_ID);

    expect(first.applied.twitchSubscriptions).toBe(1);
    expect(first.skipped).toContain('Twitch: subscription with an invalid channel');
    const settings = await prisma.archiveSettings.findUniqueOrThrow({ where: { id: 'singleton' } });
    expect(settings).toMatchObject({
      autoDownloadEnabled: true, defaultPolicy: { quality: '720p60' }, keepOriginalDays: 9,
      reencodeWindowStart: '01:00', pinnedTools: { ytdlp: '2026.10.21' }, browserAuthToken: null,
    });
    const streamer = await prisma.creator.findUniqueOrThrow({ where: { platform_externalId: { platform: 'TWITCH', externalId: '123' } }, include: { policy: true, subscriptions: true } });
    expect(streamer.folderName).toBe('somebody');
    expect(streamer.subscriptions).toMatchObject([{ userId: IMPORTER_ID, notifyNewVods: false }]);
    expect(streamer.policy?.policy).toEqual({ keepLatest: 5 });

    await runImport.applySettingsImport(doc as never, IMPORTER_ID);
    expect(await prisma.creatorSubscription.count()).toBe(1);
  });

  it('leaves a working Twitch set-up alone when the file comes from another Helprr', async () => {
    const { encryptTwitchToken, decryptTwitchToken } = await import('@/lib/twitch/token-cipher');
    vi.stubEnv('JWT_SECRET', 'the-secret-of-this-helprr-0123456789');
    const checked = new Date('2026-12-01T00:00:00Z');
    const working = {
      autoDownloadEnabled: true, minFreeGb: 80, jellyfinLibraryPath: '/media/twitch', jellyfinLibraryItemId: 'library-1',
      browserAuthToken: encryptTwitchToken('works-here'), browserAuthTokenValid: true, browserAuthTokenCheckedAt: checked,
    };
    await prisma.archiveSettings.create({ data: { id: 'singleton', ...working } });
    const apply = (twitch: unknown) => runImport.applySettingsImport({ twitch } as never, IMPORTER_ID);
    const stored = () => prisma.archiveSettings.findUniqueOrThrow({ where: { id: 'singleton' } });

    // The source had no Twitch set up.
    await apply({ settings: {}, browserAuthToken: null, subscriptions: [] });
    expect(await stored()).toMatchObject(working);

    // Its token was encrypted under another JWT_SECRET.
    vi.stubEnv('JWT_SECRET', 'the-secret-of-another-helprr-0123456789');
    const foreign = encryptTwitchToken('works-there');
    vi.stubEnv('JWT_SECRET', 'the-secret-of-this-helprr-0123456789');
    const { skipped } = await apply({ settings: { autoDownloadEnabled: true, jellyfinLibraryPath: '/other/twitch' }, browserAuthToken: foreign, subscriptions: [] });
    expect(decryptTwitchToken((await stored()).browserAuthToken)).toBe('works-here');
    expect(skipped.join()).toContain('Twitch: browser token');
    // The library id was the old path's.
    expect(await stored()).toMatchObject({ jellyfinLibraryPath: '/other/twitch', jellyfinLibraryItemId: null });

    // A token this install can read is taken, and is checked again.
    await apply({ settings: {}, browserAuthToken: encryptTwitchToken('newer'), subscriptions: [] });
    expect(decryptTwitchToken((await stored()).browserAuthToken)).toBe('newer');
    expect(await stored()).toMatchObject({ browserAuthTokenValid: null, browserAuthTokenCheckedAt: null });
  });

  it('takes a new silent baseline for a streamer nobody has followed for a while', async () => {
    const old = new Date('2026-06-01T00:00:00Z');
    const streamer = await prisma.creator.create({
      data: { platform: 'TWITCH', externalId: '123', login: 'somebody', folderName: 'somebody', displayName: 'Somebody', baselinedAt: old, nextVideosCheckAt: old },
    });
    await prisma.creatorVideo.create({
      data: { platform: 'TWITCH', externalId: 'v1', creatorId: streamer.id, title: 'Published meanwhile', type: 'ARCHIVE', sourceCreatedAt: old, durationSeconds: 60, availability: 'PUBLISHED' },
    });
    await runImport.applySettingsImport({
      twitch: { settings: {}, subscriptions: [{ twitchUserId: '123', login: 'somebody', displayName: 'Somebody', notifyNewVods: true }] },
    } as never, IMPORTER_ID);
    expect(await prisma.creator.findUniqueOrThrow({ where: { id: streamer.id } })).toMatchObject({ baselinedAt: null, nextVideosCheckAt: null });
    expect(await prisma.creatorVideo.count({ where: { notifiedAt: null } })).toBe(0);
  });

  it('never exports a two-step sign-in secret or recovery code, even with secrets included, and an import leaves it off', async () => {
    const { validateImportFile } = await import('@/lib/settings-export');
    const { POST: exportSettings } = await import('@/app/api/settings/export/route');
    const { NextRequest } = await import('next/server');
    await prisma.user.create({
      data: {
        id: 'mfa-user', username: 'mfauser', displayName: 'MFA', passwordHash: 'scrypt-hash-value',
        totpSecret: 'enc:v1:totp-secret-value', totpEnabledAt: new Date(), totpLastUsedStep: 12345,
        recoveryCodes: { create: [{ codeHash: 'recovery-code-hash-value' }] },
      },
    });

    const response = await exportSettings(new NextRequest('http://localhost/api/settings/export', {
      method: 'POST',
      body: JSON.stringify({ users: true, includeSecrets: true }),
      headers: { 'content-type': 'application/json' },
    }));
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).toContain('mfauser');
    for (const leak of ['totp-secret-value', 'recovery-code-hash-value', 'totpSecret', 'totpEnabledAt', 'totpLastUsedStep', 'recoveryCodes', 'codeHash']) {
      expect(text).not.toContain(leak);
    }
    const file = validateImportFile(JSON.parse(text));
    if (!file.ok) throw new Error(file.error);

    await reset();
    await runImport.applySettingsImport({ users: file.payload.users } as never, IMPORTER_ID);
    expect(await prisma.user.findUniqueOrThrow({ where: { username: 'mfauser' } })).toMatchObject({
      totpSecret: null, totpEnabledAt: null, totpLastUsedStep: null,
    });
    expect(await prisma.recoveryCode.count()).toBe(0);
  });

  it('carries notification channels with each account: only the exporter\'s secrets, kept on a re-import without them', async () => {
    vi.stubEnv('JWT_SECRET', 'settings-import-test-secret-long-enough-for-aes');
    const { validateImportFile } = await import('@/lib/settings-export');
    const { POST: exportSettings } = await import('@/app/api/settings/export/route');
    const { encryptSecrets, decryptSecrets } = await import('@/lib/notification-channels/config');
    const { NextRequest } = await import('next/server');
    await prisma.user.create({ data: { id: 'member-ch', username: 'chmember', displayName: 'Member', role: 'member', template: 'member' } });
    await prisma.notificationChannel.create({
      data: {
        userId: 'member-ch', type: 'ntfy', name: 'Phone', events: ['imported', 'healthWarning'],
        config: { serverUrl: 'https://ntfy.sh', priority: '3' },
        secrets: encryptSecrets({ topic: 'member-topic-value', token: 'tk_member_value' }),
      },
    });
    await prisma.notificationChannel.create({
      data: {
        userId: IMPORTER_ID, type: 'webhook', name: 'Home Assistant', events: ['securityAlert', 'healthWarning', 'healthRestored'],
        config: { headerName: 'X-Helprr-Secret' },
        secrets: encryptSecrets({ url: 'http://192.168.1.10:8123/api/webhook/admin-hook-id', headerValue: 'admin-header-value' }),
      },
    });
    const exportUsers = async (includeSecrets: boolean) => {
      const response = await exportSettings(new NextRequest('http://localhost/api/settings/export', {
        method: 'POST',
        body: JSON.stringify({ users: true, includeSecrets }),
        headers: { 'content-type': 'application/json' },
      }));
      expect(response.status).toBe(200);
      return response.text();
    };

    const plain = await exportUsers(false);
    expect(plain).toContain('"name":"Phone"');
    for (const leak of ['member-topic-value', 'tk_member_value', 'admin-hook-id', 'admin-header-value', 'enc:v1']) {
      expect(plain).not.toContain(leak);
    }
    // With secrets included: the exporter's own, never another person's.
    const withSecrets = await exportUsers(true);
    expect(withSecrets).toContain('admin-hook-id');
    expect(withSecrets).not.toContain('member-topic-value');
    expect(withSecrets).not.toContain('tk_member_value');
    expect(withSecrets).not.toContain('enc:v1');

    const full = validateImportFile(JSON.parse(withSecrets));
    const bare = validateImportFile(JSON.parse(plain));
    if (!full.ok || !bare.ok) throw new Error('invalid export');

    // A fresh install: a channel without its secrets cannot be rebuilt, so it is skipped and said so.
    await reset();
    const fresh = await runImport.applySettingsImport({ users: full.payload.users } as never, IMPORTER_ID);
    expect(fresh.skipped.some((line) => line.includes('notification channel "Phone" skipped'))).toBe(true);
    const hook = await prisma.notificationChannel.findFirstOrThrow({ where: { name: 'Home Assistant' } });
    expect(hook).toMatchObject({ userId: IMPORTER_ID, type: 'webhook', events: ['securityAlert', 'healthWarning', 'healthRestored'] });
    expect(decryptSecrets(hook.secrets)).toEqual({ url: 'http://192.168.1.10:8123/api/webhook/admin-hook-id', headerValue: 'admin-header-value' });
    expect(await prisma.notificationChannel.count()).toBe(1);

    // The same install: the member's channel is still there, and a file without secrets keeps them.
    await prisma.notificationChannel.create({
      data: {
        userId: 'member-ch', type: 'ntfy', name: 'Phone', events: [],
        config: { serverUrl: 'https://ntfy.sh', priority: '3' },
        secrets: encryptSecrets({ topic: 'member-topic-value', token: 'tk_member_value' }),
      },
    });
    await runImport.applySettingsImport({ users: bare.payload.users } as never, IMPORTER_ID);
    const phone = await prisma.notificationChannel.findFirstOrThrow({ where: { name: 'Phone' } });
    expect(phone.events).toEqual(['imported']); // a member gets no health alerts
    expect(bare.payload.users?.upgradedEvent).toBe(true);
    // A file from before "Upgraded" (no marker): upgrades came as imports then, so the channel keeps them.
    await runImport.applySettingsImport({ users: { ...bare.payload.users, upgradedEvent: undefined } } as never, IMPORTER_ID);
    expect((await prisma.notificationChannel.findFirstOrThrow({ where: { name: 'Phone' } })).events).toEqual(['imported', 'upgraded']);
    // A file from before "Health Restored" (no marker): a channel with health warnings gets it too.
    expect(bare.payload.users?.healthRestoredEvent).toBe(true);
    await prisma.notificationChannel.update({ where: { userId_name: { userId: IMPORTER_ID, name: 'Home Assistant' } }, data: { events: [] } });
    const beforeRestored = (bare.payload.users?.accounts ?? []).map((acc) => ({
      ...acc,
      notificationChannels: acc.notificationChannels?.map((ch) => ({ ...ch, events: ch.events.filter((e) => e !== 'healthRestored') })),
    }));
    await runImport.applySettingsImport({ users: { ...bare.payload.users, accounts: beforeRestored, healthRestoredEvent: undefined } } as never, IMPORTER_ID);
    expect((await prisma.notificationChannel.findFirstOrThrow({ where: { name: 'Home Assistant' } })).events).toEqual(['securityAlert', 'healthWarning', 'healthRestored']);
    expect((await prisma.notificationChannel.findFirstOrThrow({ where: { name: 'Phone' } })).events).toEqual(['imported']); // still no health for a member
    expect(decryptSecrets(phone.secrets)).toEqual({ topic: 'member-topic-value', token: 'tk_member_value' });
    expect(decryptSecrets((await prisma.notificationChannel.findFirstOrThrow({ where: { name: 'Home Assistant' } })).secrets))
      .toEqual({ url: 'http://192.168.1.10:8123/api/webhook/admin-hook-id', headerValue: 'admin-header-value' });
    expect(await prisma.notificationChannel.count()).toBe(2);
  });

  it('round-trips YouTube settings, rules and follows through export and import, without the cookies or the cleanup viewer', async () => {
    const { validateImportFile } = await import('@/lib/settings-export');
    const { POST: exportSettings } = await import('@/app/api/settings/export/route');
    const { NextRequest } = await import('next/server');
    await prisma.youtubeSettings.create({
      data: {
        id: 'singleton', autoDownloadEnabled: true, defaultPolicy: { quality: '1080p' }, typePolicies: { SHORT: { autoDownload: false } },
        jellyfinLibraryPath: '/media/youtube', jellyfinLibraryItemId: 'jf-lib', pollVideosSecs: 1800,
        cookies: 'enc:v1:cookie-secret', autoCleanupEnabled: true, cleanupJellyfinUserId: 'jf-viewer', cleanupConnectionId: 'conn-1',
      },
    });
    await prisma.archiveSettings.create({ data: { id: 'singleton', pinnedTools: { ytdlp: '2026.10.21', ytdlpYoutube: '2026.10.26' } } });
    const channel = await prisma.creator.create({
      data: { platform: 'YOUTUBE', externalId: CHANNEL, login: 'somebody', folderName: 'somebody-aaaaaa', displayName: 'Somebody', baselinedAt: new Date() },
    });
    await prisma.creatorPolicy.create({ data: { creatorId: channel.id, policy: { keepLatest: 5 }, typePolicies: { UPLOAD: { quality: '720p' } } } });
    await prisma.creatorSubscription.create({ data: { userId: IMPORTER_ID, creatorId: channel.id, notifyNewVods: false } });
    const playlist = await prisma.creatorPlaylist.create({ data: { platform: 'YOUTUBE', externalId: PLAYLIST, title: 'Mix', baselinedAt: new Date() } });
    await prisma.creatorPlaylistSubscription.create({ data: { userId: IMPORTER_ID, playlistId: playlist.id, notifyNewVideos: false } });

    const response = await exportSettings(new NextRequest('http://localhost/api/settings/export', {
      method: 'POST',
      body: JSON.stringify({ youtube: true, includeSecrets: true }),
      headers: { 'content-type': 'application/json' },
    }));
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).not.toContain('cookie-secret');
    expect(text).not.toContain('jf-viewer');
    const file = validateImportFile(JSON.parse(text));
    if (!file.ok) throw new Error(file.error);

    await reset();
    const outcome = await runImport.applySettingsImport({ youtube: file.payload.youtube } as never, IMPORTER_ID);

    expect(outcome.applied).toMatchObject({ youtubeSubscriptions: 1, youtubePlaylists: 1 });
    expect(outcome.skipped).toEqual([]);
    // Only YouTube's own pin travels in this section.
    expect((await prisma.archiveSettings.findUniqueOrThrow({ where: { id: 'singleton' } })).pinnedTools).toEqual({ ytdlpYoutube: '2026.10.26' });
    expect(await prisma.youtubeSettings.findUniqueOrThrow({ where: { id: 'singleton' } })).toMatchObject({
      autoDownloadEnabled: true, defaultPolicy: { quality: '1080p' }, typePolicies: { SHORT: { autoDownload: false } },
      jellyfinLibraryPath: '/media/youtube', pollVideosSecs: 1800,
      cookies: null, autoCleanupEnabled: false, cleanupJellyfinUserId: null, cleanupConnectionId: null,
    });
    const restored = await prisma.creator.findUniqueOrThrow({
      where: { platform_externalId: { platform: 'YOUTUBE', externalId: CHANNEL } },
      include: { policy: true, subscriptions: true },
    });
    // The folder the files already live in, and a silent first sweep.
    expect(restored).toMatchObject({ login: 'somebody', folderName: 'somebody-aaaaaa', displayName: 'Somebody', baselinedAt: null });
    expect(restored.subscriptions).toMatchObject([{ userId: IMPORTER_ID, notifyNewVods: false }]);
    expect(restored.policy).toMatchObject({ policy: { keepLatest: 5 }, typePolicies: { UPLOAD: { quality: '720p' } } });
    const list = await prisma.creatorPlaylist.findUniqueOrThrow({
      where: { platform_externalId: { platform: 'YOUTUBE', externalId: PLAYLIST } },
      include: { subscriptions: true },
    });
    expect(list).toMatchObject({ title: 'Mix', baselinedAt: null });
    expect(list.subscriptions).toMatchObject([{ userId: IMPORTER_ID, notifyNewVideos: false }]);

    await runImport.applySettingsImport({ youtube: file.payload.youtube } as never, IMPORTER_ID);
    expect(await prisma.creator.count()).toBe(1);
    expect(await prisma.creatorSubscription.count()).toBe(1);
    expect(await prisma.creatorPlaylistSubscription.count()).toBe(1);
  });

  it('holds a hostile YouTube section to what following by hand allows', async () => {
    // Another channel already has the folder the file names.
    await prisma.creator.create({ data: { platform: 'YOUTUBE', externalId: channelId(9), login: 'taken', folderName: 'taken', displayName: 'Taken' } });
    // Known but unwatched: what it published meanwhile is history, not news.
    const unwatched = await prisma.creator.create({
      data: { platform: 'YOUTUBE', externalId: channelId(2), login: 'quiet', folderName: 'quiet', displayName: 'Quiet', baselinedAt: new Date(), nextVideosCheckAt: new Date() },
    });
    await prisma.creatorVideo.create({
      data: { platform: 'YOUTUBE', externalId: 'aaaaaaaaaaa', creatorId: unwatched.id, type: 'UPLOAD', title: 'Old', sourceCreatedAt: new Date(), durationSeconds: 60 },
    });
    await prisma.youtubeSettings.create({ data: { id: 'singleton', cookies: 'enc:v1:keep-me', cleanupGeneration: 4 } });
    const job = await prisma.archiveJob.create({ data: { platform: 'YOUTUBE', kind: 'DELETE_FILES', requestedByUsername: 'Automatic cleanup' } });

    const outcome = await runImport.applySettingsImport({
      youtube: {
        settings: {
          autoDownloadEnabled: 'yes', defaultPolicy: { quality: '720p', evil: true }, jellyfinLibraryPath: '/media/../etc',
          pollVideosSecs: 5, cookies: 'plain-cookies', autoCleanupEnabled: true, cleanupJellyfinUserId: 'someone',
        },
        subscriptions: [
          { channelId: '../../etc', login: 'x', folderName: 'x' },
          { channelId: channelId(1), login: 'Evil Handle!', folderName: '../../etc', displayName: 'x'.repeat(500) },
          { channelId: channelId(3), login: 'taken', folderName: 'taken' },
          { channelId: channelId(2), login: 'quiet', folderName: 'quiet' },
        ],
        playlists: [
          { playlistId: 'not a playlist', title: 'Bad' },
          { playlistId: playlistId(1), title: 'y'.repeat(500), notifyNewVideos: 'no' },
        ],
      },
    } as never, IMPORTER_ID);

    expect(outcome.applied).toMatchObject({ youtubeSubscriptions: 3, youtubePlaylists: 1 });
    expect(outcome.skipped).toEqual(['YouTube: subscription with an invalid channel', 'YouTube: playlist with an invalid id']);
    expect(await prisma.youtubeSettings.findUniqueOrThrow({ where: { id: 'singleton' } })).toMatchObject({
      autoDownloadEnabled: false, jellyfinLibraryPath: null, pollVideosSecs: 600,
      cookies: 'enc:v1:keep-me', autoCleanupEnabled: false, cleanupJellyfinUserId: null, cleanupGeneration: 5,
    });
    expect((await prisma.youtubeSettings.findUniqueOrThrow({ where: { id: 'singleton' } })).defaultPolicy).toEqual({ quality: '720p' });
    const folder = async (i: number) => (await prisma.creator.findUniqueOrThrow({
      where: { platform_externalId: { platform: 'YOUTUBE', externalId: channelId(i) } },
    }));
    // An unsafe folder or handle falls back to the channel id, and a taken folder gets the suffix.
    expect(await folder(1)).toMatchObject({ login: channelId(1), folderName: channelId(1).toLowerCase(), displayName: 'x'.repeat(100) });
    expect((await folder(3)).folderName).toBe(`taken-${channelId(3).slice(-6)}`);
    expect(await folder(2)).toMatchObject({ folderName: 'quiet', baselinedAt: null, nextVideosCheckAt: null });
    expect((await prisma.creatorVideo.findFirstOrThrow({ where: { creatorId: unwatched.id } })).notifiedAt).not.toBeNull();
    const list = await prisma.creatorPlaylist.findFirstOrThrow({ include: { subscriptions: true } });
    expect(list.title).toHaveLength(200);
    expect(list.subscriptions).toMatchObject([{ notifyNewVideos: true }]);
    // A cleanup delete queued under the old rules must not run.
    expect((await prisma.archiveJob.findUniqueOrThrow({ where: { id: job.id } })).state).toBe('CANCELLED');
  });

  it("keeps this install's YouTube settings when the file has none, and its library id while the path is the same", async () => {
    await prisma.youtubeSettings.create({
      data: { id: 'singleton', autoDownloadEnabled: true, pollVideosSecs: 1200, jellyfinLibraryPath: '/media/youtube', jellyfinLibraryItemId: 'jf-lib' },
    });
    const settings = () => prisma.youtubeSettings.findUniqueOrThrow({ where: { id: 'singleton' } });

    await runImport.applySettingsImport({ youtube: { subscriptions: [], playlists: [] } } as never, IMPORTER_ID);
    expect(await settings()).toMatchObject({ autoDownloadEnabled: true, pollVideosSecs: 1200, jellyfinLibraryItemId: 'jf-lib' });

    await runImport.applySettingsImport({ youtube: { settings: { jellyfinLibraryPath: '/media/youtube' } } } as never, IMPORTER_ID);
    expect(await settings()).toMatchObject({ autoDownloadEnabled: false, jellyfinLibraryItemId: 'jf-lib' });

    // That id names the library at the old path.
    await runImport.applySettingsImport({ youtube: { settings: { jellyfinLibraryPath: '/media/other' } } } as never, IMPORTER_ID);
    expect(await settings()).toMatchObject({ jellyfinLibraryPath: '/media/other', jellyfinLibraryItemId: null });
  });

  it("imports each platform's pinned tools without touching the other's", async () => {
    const { POST: exportSettings } = await import('@/app/api/settings/export/route');
    const { NextRequest } = await import('next/server');
    await prisma.archiveSettings.create({ data: { id: 'singleton', pinnedTools: { td: '1.56.4', ytdlpYoutube: '2026.10.26' } } });
    const pins = async () => (await prisma.archiveSettings.findUniqueOrThrow({ where: { id: 'singleton' } })).pinnedTools;
    const exported = await (await exportSettings(new NextRequest('http://localhost/api/settings/export', {
      method: 'POST', body: JSON.stringify({ twitch: true }), headers: { 'content-type': 'application/json' },
    }))).json();
    expect(exported.twitch.settings.pinnedTools).toEqual({ td: '1.56.4' });

    await runImport.applySettingsImport({ twitch: { settings: { pinnedTools: { ytdlp: '2026.10.21', ytdlpYoutube: '1' } } } } as never, IMPORTER_ID);
    expect(await pins()).toEqual({ ytdlp: '2026.10.21', ytdlpYoutube: '2026.10.26' });

    const youtube = (settings: unknown) => runImport.applySettingsImport({ youtube: { settings } } as never, IMPORTER_ID);
    // An older file says nothing about the pin, and a bad version is not taken over.
    await youtube({});
    await youtube({ pinnedYtdlp: '../x' });
    expect(await pins()).toEqual({ ytdlp: '2026.10.21', ytdlpYoutube: '2026.10.26' });
    await youtube({ pinnedYtdlp: '2026.12.12' });
    expect(await pins()).toEqual({ ytdlp: '2026.10.21', ytdlpYoutube: '2026.12.12' });
    await youtube({ pinnedYtdlp: null });
    expect(await pins()).toEqual({ ytdlp: '2026.10.21' });
  });

  it('brings reminders back to the same Radarr on an install that gave it another id', async () => {
    const { POST: exportSettings } = await import('@/app/api/settings/export/route');
    const radarr = (id: string, label: string) => prisma.serviceConnection.create({ data: { id, type: 'RADARR', label, url: `http://${label.toLowerCase()}:7878`, apiKey: 'k', isDefault: label === 'Films' } });
    await radarr('old-films', 'Films');
    await radarr('old-anime', 'Anime');
    // Each Radarr counts its films itself, so both have a film 5.
    for (const [instanceId, title] of [['old-films', 'Shrek 5'], ['old-anime', 'Akira']]) {
      await prisma.scheduledAlert.create({ data: {
        userId: IMPORTER_ID, source: 'RADARR', externalId: '5', mediaType: 'movie', instanceId, title, href: `/movies/5?instance=${instanceId}`,
        scheduleMode: 'release_relative', scope: 'movie', releaseTypes: ['digital'], timeZone: 'UTC',
      } });
    }
    const exported = await (await exportSettings(new NextRequest('http://localhost/api/settings/export', {
      method: 'POST', body: JSON.stringify({ scheduledAlerts: true }),
    }))).json();

    await prisma.scheduledAlert.deleteMany();
    await prisma.serviceConnection.deleteMany();
    await radarr('new-films', 'Films');
    await radarr('new-anime', 'Anime');
    const restored = async () => (await prisma.scheduledAlert.findMany({ orderBy: { title: 'asc' } })).map((a) => [a.title, a.instanceId, a.href]);
    await runImport.applySettingsImport(exported, IMPORTER_ID);
    await runImport.applySettingsImport(exported, IMPORTER_ID);
    expect(await restored()).toEqual([
      ['Akira', 'new-anime', '/movies/5?instance=new-anime'],
      ['Shrek 5', 'new-films', '/movies/5?instance=new-films'],
    ]);

    // Without that Radarr, film 5 could be another film's reminder.
    await prisma.scheduledAlert.deleteMany();
    await prisma.serviceConnection.update({ where: { id: 'new-anime' }, data: { label: 'Kids' } });
    const outcome = await runImport.applySettingsImport(exported, IMPORTER_ID);
    expect((await restored()).map(([title]) => title)).toEqual(['Shrek 5']);
    expect(outcome.skipped.join()).toContain('Alert "Akira" skipped: the RADARR instance "Anime"');

    // Nor may it go to the only Radarr here, whose film 5 is another one.
    await prisma.scheduledAlert.deleteMany();
    await prisma.serviceConnection.delete({ where: { id: 'new-anime' } });
    await runImport.applySettingsImport(exported, IMPORTER_ID);
    expect((await restored()).map(([title]) => title)).toEqual(['Shrek 5']);

    // One that an earlier Helprr restored without its Radarr is the same reminder, not a second one.
    await prisma.scheduledAlert.updateMany({ data: { instanceId: null } });
    await runImport.applySettingsImport(exported, IMPORTER_ID);
    expect((await restored()).map(([title, instanceId]) => [title, instanceId])).toEqual([['Shrek 5', null]]);
  });

  it('leaves YouTube alone when an older export without the section is imported', async () => {
    const { validateImportFile } = await import('@/lib/settings-export');
    await prisma.youtubeSettings.create({ data: { id: 'singleton', autoDownloadEnabled: true, pollVideosSecs: 1200, cleanupGeneration: 2 } });
    const older: Partial<ReturnType<typeof fullDocument>> = fullDocument();
    delete older.youtube;
    const file = validateImportFile({ kind: 'helprr-settings-export', version: 2, zustandVersion: 0, ...older });
    if (!file.ok) throw new Error(file.error);

    const outcome = await runImport.applySettingsImport(file.payload as never, IMPORTER_ID);

    expect(outcome.applied).toMatchObject({ users: 1, youtubeSubscriptions: 0, youtubePlaylists: 0 });
    expect(await prisma.youtubeSettings.findUniqueOrThrow({ where: { id: 'singleton' } })).toMatchObject({
      autoDownloadEnabled: true, pollVideosSecs: 1200, cleanupGeneration: 2,
    });
  });

  it('imports as many YouTube follows as the section limits allow within the transaction timeout', async () => {
    const { IMPORT_SECTION_LIMITS, validateImportSectionLimits } = await import('@/lib/settings-import/limits');
    const doc = {
      youtube: {
        subscriptions: Array.from({ length: IMPORT_SECTION_LIMITS.youtubeChannels }, (_, i) => ({
          channelId: channelId(i), login: `channel${i}`, folderName: `channel${i}`, displayName: `Channel ${i}`, notifyNewVods: true,
          policy: { keepLatest: 5 },
        })),
        playlists: Array.from({ length: IMPORT_SECTION_LIMITS.youtubePlaylists }, (_, i) => ({ playlistId: playlistId(i), title: `List ${i}`, notifyNewVideos: true })),
      },
    };
    expect(validateImportSectionLimits(doc as never)).toBeNull();

    const started = performance.now();
    const outcome = await runImport.applySettingsImport(doc as never, IMPORTER_ID);
    const firstMs = performance.now() - started;
    const again = performance.now();
    await runImport.applySettingsImport(doc as never, IMPORTER_ID);
    console.log(`[benchmark] YouTube follows at the limits: ${Math.round(firstMs)} ms created, ${Math.round(performance.now() - again)} ms re-imported`);

    expect(outcome.applied).toMatchObject({
      youtubeSubscriptions: IMPORT_SECTION_LIMITS.youtubeChannels, youtubePlaylists: IMPORT_SECTION_LIMITS.youtubePlaylists,
    });
  }, 180_000);

  it('keeps what one upsert per row did: merged tags, kept values, first alert, replaced entries', async () => {
    const tagLinks = async () => Number((await prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM "_WatchlistItemTags"`)[0].n);
    const doc = {
      watchlist: {
        items: [
          { ...watchlistItem(1, ['a']), addedAt: '2020-01-01T00:00:00.000Z' },
          // A later duplicate: its title wins, its empty poster/overview/rating do not, nor does its addedAt.
          { ...watchlistItem(1, ['b']), title: 'Renamed', posterUrl: null, overview: null, rating: null, addedAt: '2024-01-01T00:00:00.000Z' },
          watchlistItem(2, []),
        ],
        tags: [{ name: 'a', color: '#111111' }],
      },
      scheduledAlerts: { alerts: [alert(1), { ...alert(1), title: 'Duplicate' }, alert(2, 'absolute')] },
      serviceConnections: [{ type: 'SONARR', label: 'Sonarr Anime', url: 'http://sonarr:8989', apiKey: 'k', isDefault: true }],
      animeMappings: { mappings: [mapping(1, 3)] },
    };
    const first = await runImport.applySettingsImport(doc as never, IMPORTER_ID);

    // A later duplicate item wins and its tags join the earlier one's.
    expect(first.applied).toMatchObject({ watchlistItems: 2, scheduledAlerts: 2, animeMappings: 1 });
    const item = await prisma.watchlistItem.findFirstOrThrow({ where: { externalId: '100001' }, include: { tags: true } });
    expect(item).toMatchObject({
      title: 'Renamed', posterUrl: 'https://image.tmdb.org/t/p/w342/1.jpg', overview: 'An overview.', rating: 70,
      addedAt: new Date('2020-01-01T00:00:00.000Z'),
    });
    expect(item.tags.map((t) => t.name).sort()).toEqual(['a', 'b']);
    expect((await prisma.watchlistTag.findFirstOrThrow({ where: { name: 'a' } })).color).toBe('#111111');
    // The first of two identical alerts is kept, and the absolute one has its occurrence.
    expect((await prisma.scheduledAlert.findMany({ orderBy: { title: 'asc' } })).map((a) => a.title)).toEqual(['Alert 1', 'Alert 2']);
    expect(await prisma.scheduledAlertOccurrence.count()).toBe(1);
    expect(await tagLinks()).toBe(2);

    // Re-import: no new rows or links; an item's stored values survive fields the
    // file leaves empty, its reminder is re-armed, and mapping entries are replaced.
    await prisma.watchlistItem.update({ where: { id: item.id }, data: { reminderNotifiedAt: new Date() } });
    await runImport.applySettingsImport({
      ...doc,
      watchlist: {
        items: [
          { ...watchlistItem(1, ['a']), posterUrl: 'https://image.tmdb.org/t/p/w342/new.jpg', overview: null },
          { ...watchlistItem(1, ['a']), title: 'Again', posterUrl: null, overview: null, addedAt: '2025-01-01T00:00:00.000Z' },
        ],
        tags: [],
      },
      animeMappings: { mappings: [mapping(1, 1)] },
    } as never, IMPORTER_ID);
    const again = await prisma.watchlistItem.findUniqueOrThrow({ where: { id: item.id } });
    expect(again).toMatchObject({
      title: 'Again', posterUrl: 'https://image.tmdb.org/t/p/w342/new.jpg', overview: item.overview,
      addedAt: item.addedAt, reminderNotifiedAt: null,
    });
    expect(await prisma.watchlistItem.count()).toBe(2);
    expect(await tagLinks()).toBe(2);
    expect(await prisma.scheduledAlert.count()).toBe(2);
    expect(await prisma.aniListSeriesMappingEntry.count()).toBe(1);
  });

  // Each domain in turn fails after the ones before it have written: the whole
  // import must roll back.
  it.each([
    ['app settings', () => import('@/lib/settings-import/app-settings'), 'applyAppSettingsInTxn'],
    ['services', () => import('@/lib/settings-import/services'), 'applyServiceConnectionInTxn'],
    ['notifications', () => import('@/lib/settings-import/notifications'), 'applyNotificationDeviceInTxn'],
    ['cleanup', () => import('@/lib/settings-import/cleanup'), 'applyCleanupInTxn'],
    ['youtube', () => import('@/lib/settings-import/youtube'), 'applyYoutubeInTxn'],
    ['layouts', () => import('@/lib/settings-import/layouts'), 'applyDashboardLayoutsInTxn'],
    ['alerts', () => import('@/lib/settings-import/alerts'), 'applyPreparedScheduledAlerts'],
    ['watchlist', () => import('@/lib/settings-import/watchlist'), 'applyPreparedWatchlist'],
    ['anime mappings', () => import('@/lib/settings-import/anime-mappings'), 'applyPreparedAnimeMappings'],
    ['users', () => import('@/lib/settings-import/users'), 'applyUsersInTxn'],
  ] as const)('a failure in %s leaves nothing behind', async (_name, load, fn) => {
    const section = await load();
    vi.spyOn(section as unknown as Record<string, () => Promise<unknown>>, fn).mockRejectedValueOnce(new Error('injected failure'));

    await expect(runImport.applySettingsImport(fullDocument() as never, IMPORTER_ID)).rejects.toThrow('injected failure');

    expect(await written()).toEqual({ appSettings: 0, services: 0, prefs: 0, stall: 0, layouts: 0, alerts: 0, watchlist: 0, mappings: 0, users: 0, youtube: 0 });
    expect(await prisma.creator.count()).toBe(0);
    expect(await prisma.youtubeSettings.count()).toBe(0);
  });

  describe('the three ways to import user accounts', () => {
    const FIRST_ADMIN = 'user-bootstrap-admin';
    let hashA: string;
    let hashB: string;

    beforeAll(async () => {
      const { hashPassword } = await import('@/lib/password');
      [hashA, hashB] = await Promise.all([hashPassword('this-install-password-1'), hashPassword('other-install-password-2')]);
    });

    /** This install: its first admin "admin", signed in, with settings, a watchlist item and a member "bob". */
    async function seedThisInstall() {
      await prisma.user.create({
        data: {
          id: FIRST_ADMIN, username: 'admin', displayName: 'Here Admin', passwordHash: hashA, role: 'admin', template: 'admin',
          sessions: { create: [{ id: 'first-admin-session' }] },
          settings: { create: { timeZone: 'Asia/Kolkata' } },
          watchlistItems: { create: [{ source: 'TMDB', externalId: '1', mediaType: 'movie', title: 'Kept' }] },
        },
      });
      await prisma.user.create({ data: { id: 'here-bob', username: 'bob', displayName: 'Bob Here', role: 'member', template: 'member' } });
    }

    /** Another install's export: its first admin shares this one's fixed id. */
    function otherInstallUsers(firstAdminName = 'owner') {
      const account = (id: string, username: string, role: string, passwordHash?: string) => ({
        id, username, displayName: `${username} (other)`, role, status: 'active', template: role,
        permissions: {}, jellyfinUserId: null, seerrUserId: null, ...(passwordHash ? { passwordHash } : {}),
        settings: { timeZone: 'Europe/Paris', upcomingNotifyMode: null, activityDigestMode: null, quietHoursEnabled: false, quietHoursStart: null, quietHoursEnd: null },
        anilist: null,
        watchlist: { items: [watchlistItem(9)], tags: [] }, scheduledAlerts: [], dashboardLayouts: [], notificationChannels: [],
      });
      return {
        accounts: [
          account(FIRST_ADMIN, firstAdminName, 'admin', hashB),
          // Another install's cuid that happens to be bob's id here: never re-attached outside Restore.
          account('here-bob', 'carol', 'member'),
          account('other-bob', 'bob', 'member'),
        ],
        musicManageFiles: true as const,
      };
    }

    const firstAdmin = () => prisma.user.findUniqueOrThrow({ where: { id: FIRST_ADMIN }, include: { settings: true } });
    const liveSessions = (userId: string) => prisma.session.count({ where: { userId, revokedAt: null } });

    it("Restore: the other install's first admin replaces this one, signing it out; the importer is told when that is them", async () => {
      await seedThisInstall();
      const outcome = await runImport.applySettingsImport({ users: otherInstallUsers(), usersMode: 'restore' } as never, FIRST_ADMIN);

      expect(await firstAdmin()).toMatchObject({ username: 'owner', passwordHash: hashB, role: 'admin', status: 'active', settings: { timeZone: 'Europe/Paris' } });
      expect(await liveSessions(FIRST_ADMIN)).toBe(0);
      expect(outcome.importerSignedOut).toEqual({ username: 'owner', renamedBehindProxy: false });
      // Same-install semantics for everyone else: the id re-attaches bob's row as "carol".
      expect(await prisma.user.findUniqueOrThrow({ where: { id: 'here-bob' } })).toMatchObject({ username: 'carol' });
    });

    it('Restore by another admin does not report them signed out', async () => {
      await seedThisInstall();
      const outcome = await runImport.applySettingsImport({ users: otherInstallUsers(), usersMode: 'restore' } as never, IMPORTER_ID);
      expect(outcome.importerSignedOut).toBeNull();
      expect(await liveSessions(FIRST_ADMIN)).toBe(0);
    });

    it("Restore: an entry that reaches this install's first admin by username cannot demote or disable it", async () => {
      await seedThisInstall();
      const users = { accounts: [{ ...otherInstallUsers().accounts[2], id: 'other-x', username: 'admin', role: 'member', status: 'disabled', template: 'member' }] };
      await runImport.applySettingsImport({ users, usersMode: 'restore' } as never, IMPORTER_ID);
      expect(await firstAdmin()).toMatchObject({ role: 'admin', status: 'active', template: 'admin' });
    });

    it('Restore applies the file\'s first admin before a same-named entry that comes earlier in a reordered file', async () => {
      await seedThisInstall();
      const users = otherInstallUsers('owner');
      // Hand-reordered: an "admin" member before the file's first admin.
      users.accounts.unshift({ ...users.accounts[2], id: 'other-x', username: 'admin', displayName: 'Imposter', passwordHash: hashB } as never);
      await runImport.applySettingsImport({ users, usersMode: 'restore' } as never, IMPORTER_ID);

      expect(await firstAdmin()).toMatchObject({ username: 'owner', displayName: 'owner (other)' });
      // The "admin" entry is its own account, not merged into the first admin.
      const imposter = await prisma.user.findUniqueOrThrow({ where: { username: 'admin' } });
      expect(imposter).toMatchObject({ id: 'other-x', displayName: 'Imposter', role: 'member' });
    });

    it('a rename alone ends a sign-in proxy session, and the import says so; a password session stays', async () => {
      await seedThisInstall();
      const users = { accounts: [{ ...otherInstallUsers('owner').accounts[0], passwordHash: undefined }] };

      const proxied = await runImport.applySettingsImport({ users, usersMode: 'restore' } as never, FIRST_ADMIN, null, true);
      expect(proxied.importerSignedOut).toEqual({ username: 'owner', renamedBehindProxy: true });
      expect(await firstAdmin()).toMatchObject({ username: 'owner', passwordHash: hashA });

      await reset();
      await seedThisInstall();
      const local = await runImport.applySettingsImport({ users, usersMode: 'restore' } as never, FIRST_ADMIN, null, false);
      expect(local.importerSignedOut).toBeNull();
      expect(await liveSessions(FIRST_ADMIN)).toBe(1);
    });

    it("Match by username: the first admin stays when no file account has its username", async () => {
      await seedThisInstall();
      const outcome = await runImport.applySettingsImport({ users: otherInstallUsers(), usersMode: 'match-username' } as never, FIRST_ADMIN);

      expect(await firstAdmin()).toMatchObject({ username: 'admin', passwordHash: hashA, settings: { timeZone: 'Asia/Kolkata' } });
      expect(await liveSessions(FIRST_ADMIN)).toBe(1);
      expect(outcome.importerSignedOut).toBeNull();
      // The other first admin becomes an ordinary admin with a fresh id.
      const owner = await prisma.user.findUniqueOrThrow({ where: { username: 'owner' } });
      expect(owner).toMatchObject({ role: 'admin', passwordHash: hashB });
      expect(owner.id).not.toBe(FIRST_ADMIN);
      // bob matched by name; carol is new, not bob's row under the file's id.
      expect(await prisma.user.findUniqueOrThrow({ where: { id: 'here-bob' } })).toMatchObject({ username: 'bob', displayName: 'bob (other)' });
      const carol = await prisma.user.findUniqueOrThrow({ where: { username: 'carol' } });
      expect(carol.id).not.toBe('here-bob');
      expect(await prisma.watchlistItem.count({ where: { userId: FIRST_ADMIN } })).toBe(1);
    });

    it('Match by username: the same username updates the first admin, still pinned admin and active', async () => {
      await seedThisInstall();
      const users = otherInstallUsers();
      // A non-first-admin entry named like this install's first admin, trying to demote and disable it.
      users.accounts.push({ ...users.accounts[2], id: 'other-x', username: 'admin', role: 'member', status: 'disabled', template: 'member', passwordHash: hashB } as never);
      const outcome = await runImport.applySettingsImport({ users, usersMode: 'match-username' } as never, FIRST_ADMIN);

      expect(await firstAdmin()).toMatchObject({ username: 'admin', role: 'admin', status: 'active', template: 'admin', passwordHash: hashB });
      expect(await liveSessions(FIRST_ADMIN)).toBe(0);
      expect(outcome.importerSignedOut).toEqual({ username: 'admin', renamedBehindProxy: false });
    });

    it("Keep this install's first admin: never changed, even by a file account with its username", async () => {
      await seedThisInstall();
      const users = otherInstallUsers('admin');
      const outcome = await runImport.applySettingsImport({ users, usersMode: 'keep-first-admin' } as never, FIRST_ADMIN);

      const kept = await firstAdmin();
      expect(kept).toMatchObject({ username: 'admin', displayName: 'Here Admin', passwordHash: hashA, settings: { timeZone: 'Asia/Kolkata' } });
      expect(await liveSessions(FIRST_ADMIN)).toBe(1);
      expect(await prisma.watchlistItem.count({ where: { userId: FIRST_ADMIN } })).toBe(1);
      expect(outcome.importerSignedOut).toBeNull();
      expect(outcome.skipped).toContain('User "admin" skipped: this install\'s first admin is kept as it is');
      // Everyone else is imported by username.
      expect(outcome.applied.users).toBe(2);
      expect(await prisma.user.findUniqueOrThrow({ where: { id: 'here-bob' } })).toMatchObject({ displayName: 'bob (other)' });
    });

    it('Keep: the first admin of the file is added as an ordinary account when its name is free', async () => {
      await seedThisInstall();
      await runImport.applySettingsImport({ users: otherInstallUsers('owner'), usersMode: 'keep-first-admin' } as never, IMPORTER_ID);
      expect((await prisma.user.findUniqueOrThrow({ where: { username: 'owner' } })).id).not.toBe(FIRST_ADMIN);
      expect(await firstAdmin()).toMatchObject({ username: 'admin', passwordHash: hashA });
    });

    it.each(['match-username', 'keep-first-admin'] as const)(
      '%s: another admin importing is matched by username, keeps their role and is told they were signed out',
      async (usersMode) => {
        await seedThisInstall();
        await prisma.session.create({ data: { id: 'importer-session', userId: IMPORTER_ID } });
        const users = otherInstallUsers();
        users.accounts.push({ ...users.accounts[2], id: 'other-importer', username: 'importer', role: 'member', status: 'disabled', template: 'member', passwordHash: hashB } as never);
        const outcome = await runImport.applySettingsImport({ users, usersMode } as never, IMPORTER_ID);

        expect(await prisma.user.findUniqueOrThrow({ where: { id: IMPORTER_ID } })).toMatchObject({ role: 'admin', status: 'active', passwordHash: hashB });
        expect(await liveSessions(IMPORTER_ID)).toBe(0);
        expect(outcome.importerSignedOut).toEqual({ username: 'importer', renamedBehindProxy: false });
      },
    );

    it('a username clash with another account skips the entry in every mode instead of failing the import', async () => {
      await seedThisInstall();
      for (const usersMode of ['restore', 'match-username', 'keep-first-admin'] as const) {
        // Restore: the file's first admin is named like bob. Elsewhere bob is matched, so nothing clashes.
        const outcome = await runImport.applySettingsImport({ users: otherInstallUsers('bob'), usersMode } as never, IMPORTER_ID);
        if (usersMode === 'restore') expect(outcome.skipped).toContain('User "bob" skipped: username already belongs to another account');
      }
      expect(await prisma.user.count({ where: { username: 'bob' } })).toBe(1);
    });

    it.each(['restore', 'match-username', 'keep-first-admin'] as const)(
      '%s: a failure after the first admin was written rolls every change back',
      async (usersMode) => {
        await seedThisInstall();
        const store = await import('@/lib/recommendations/profile-store');
        vi.spyOn(store, 'markTasteProfileStale').mockRejectedValueOnce(new Error('injected failure'));
        // "admin" in the file so every mode writes an existing account before the failure.
        const users = otherInstallUsers(usersMode === 'keep-first-admin' ? 'owner' : 'admin');

        await expect(runImport.applySettingsImport({ users, usersMode, appSettings: { pollingIntervalSecs: 45 } } as never, FIRST_ADMIN))
          .rejects.toThrow('injected failure');

        expect(await firstAdmin()).toMatchObject({ username: 'admin', displayName: 'Here Admin', passwordHash: hashA, settings: { timeZone: 'Asia/Kolkata' } });
        expect(await liveSessions(FIRST_ADMIN)).toBe(1);
        expect(await prisma.user.findUniqueOrThrow({ where: { id: 'here-bob' } })).toMatchObject({ username: 'bob', displayName: 'Bob Here' });
        expect(await prisma.user.count()).toBe(3);
        expect(await prisma.appSettings.count()).toBe(0);
      },
    );

    it.each(['restore', 'match-username', 'keep-first-admin'] as const)(
      '%s: an old export (no per-account content, no passwords, no musicManageFiles) still imports',
      async (usersMode) => {
        await seedThisInstall();
        const v1 = { accounts: [
          { id: FIRST_ADMIN, username: 'admin', displayName: 'Old', role: 'admin', status: 'active', template: 'admin', permissions: {}, jellyfinUserId: null, seerrUserId: null, settings: null, anilist: null },
          { id: 'old-member', username: 'dave', displayName: 'Dave', role: 'member', status: 'active', template: 'member', permissions: { 'music.delete': true }, jellyfinUserId: null, seerrUserId: null, settings: null, anilist: null },
        ] };
        const outcome = await runImport.applySettingsImport({ users: v1, usersMode } as never, IMPORTER_ID);
        expect(await prisma.user.findUniqueOrThrow({ where: { username: 'dave' } })).toMatchObject({ permissions: { 'music.delete': true, 'music.manageFiles': true } });
        expect(await firstAdmin()).toMatchObject({ passwordHash: hashA, displayName: usersMode === 'keep-first-admin' ? 'Here Admin' : 'Old' });
        expect(await liveSessions(FIRST_ADMIN)).toBe(1);
        expect(outcome.importerSignedOut).toBeNull();
      },
    );

    it('refuses an unknown mode before writing anything', async () => {
      await seedThisInstall();
      await expect(runImport.applySettingsImport({ users: otherInstallUsers(), usersMode: 'merge', appSettings: { pollingIntervalSecs: 45 } } as never, FIRST_ADMIN))
        .rejects.toThrow('Unknown users import mode');
      expect(await firstAdmin()).toMatchObject({ username: 'admin', passwordHash: hashA });
      expect(await prisma.appSettings.count()).toBe(0);
    });
  });

  it("restores a user's date and time format, treating unknown or missing values as automatic", async () => {
    const doc = fullDocument();
    doc.users.accounts[0].settings = {
      timeZone: null, upcomingNotifyMode: null, activityDigestMode: null,
      quietHoursEnabled: false, quietHoursStart: null, quietHoursEnd: null,
      timeFormat: '24h', dateFormat: 'bogus',
    } as never;
    await runImport.applySettingsImport(doc as never, IMPORTER_ID);
    expect(await prisma.userSettings.findUnique({ where: { userId: 'member-1' }, select: { timeFormat: true, dateFormat: true } }))
      .toEqual({ timeFormat: '24h', dateFormat: null });

    // An export from before the preference existed resets it to automatic.
    doc.users.accounts[0].settings = {
      timeZone: null, upcomingNotifyMode: null, activityDigestMode: null,
      quietHoursEnabled: false, quietHoursStart: null, quietHoursEnd: null,
    } as never;
    await runImport.applySettingsImport(doc as never, IMPORTER_ID);
    expect(await prisma.userSettings.findUnique({ where: { userId: 'member-1' }, select: { timeFormat: true, dateFormat: true } }))
      .toEqual({ timeFormat: null, dateFormat: null });
  });

  it("restores a user's New episode window, defaulting to 14 days for older or invalid values", async () => {
    const doc = fullDocument();
    const base = {
      timeZone: null, upcomingNotifyMode: null, activityDigestMode: null,
      quietHoursEnabled: false, quietHoursStart: null, quietHoursEnd: null,
    };
    const days = async () => (await prisma.userSettings.findUnique({ where: { userId: 'member-1' }, select: { watchingEpisodeDays: true } }))?.watchingEpisodeDays;
    doc.users.accounts[0].settings = { ...base, watchingEpisodeDays: 0 } as never;
    await runImport.applySettingsImport(doc as never, IMPORTER_ID);
    expect(await days()).toBe(0);

    doc.users.accounts[0].settings = { ...base, watchingEpisodeDays: 5 } as never;
    await runImport.applySettingsImport(doc as never, IMPORTER_ID);
    expect(await days()).toBe(14);

    doc.users.accounts[0].settings = base as never;
    await runImport.applySettingsImport(doc as never, IMPORTER_ID);
    expect(await days()).toBe(14);
  });

  it("restores a user's calendar Monitored only default, off for older exports", async () => {
    const doc = fullDocument();
    const base = {
      timeZone: null, upcomingNotifyMode: null, activityDigestMode: null,
      quietHoursEnabled: false, quietHoursStart: null, quietHoursEnd: null,
    };
    const monitoredOnly = async () => (await prisma.userSettings.findUnique({ where: { userId: 'member-1' }, select: { calendarMonitoredOnly: true } }))?.calendarMonitoredOnly;
    doc.users.accounts[0].settings = { ...base, calendarMonitoredOnly: true } as never;
    await runImport.applySettingsImport(doc as never, IMPORTER_ID);
    expect(await monitoredOnly()).toBe(true);

    doc.users.accounts[0].settings = { ...base, calendarMonitoredOnly: 'yes' } as never;
    await runImport.applySettingsImport(doc as never, IMPORTER_ID);
    expect(await monitoredOnly()).toBe(false);

    doc.users.accounts[0].settings = { ...base, calendarMonitoredOnly: true } as never;
    await runImport.applySettingsImport(doc as never, IMPORTER_ID);
    doc.users.accounts[0].settings = base as never;
    await runImport.applySettingsImport(doc as never, IMPORTER_ID);
    expect(await monitoredOnly()).toBe(false);
  });

  it("restores a user's new video count settings, on for older exports", async () => {
    const doc = fullDocument();
    const base = {
      timeZone: null, upcomingNotifyMode: null, activityDigestMode: null,
      quietHoursEnabled: false, quietHoursStart: null, quietHoursEnd: null,
    };
    const saved = () => prisma.userSettings.findUnique({ where: { userId: 'member-1' }, select: { showNewVideoCounts: true, downloadedCountsAsSeen: true } });
    doc.users.accounts[0].settings = { ...base, showNewVideoCounts: false, downloadedCountsAsSeen: false } as never;
    await runImport.applySettingsImport(doc as never, IMPORTER_ID);
    expect(await saved()).toEqual({ showNewVideoCounts: false, downloadedCountsAsSeen: false });

    doc.users.accounts[0].settings = base as never;
    await runImport.applySettingsImport(doc as never, IMPORTER_ID);
    expect(await saved()).toEqual({ showNewVideoCounts: true, downloadedCountsAsSeen: true });
  });

  it("leaves an existing user's taste profile to be rebuilt, since their links may have changed", async () => {
    const built = new Date('2026-10-20T00:00:00.000Z');
    for (const [id, username] of [['member-1', 'member'], ['other-1', 'other']]) {
      await prisma.user.create({ data: { id, username, displayName: username, role: 'member', template: 'member' } });
      await prisma.userTasteProfile.create({ data: { userId: id, profile: {}, version: 1, builtAt: built } });
    }
    const doc = fullDocument();
    doc.users.accounts[0].anilist = { anilistUserId: 77, username: 'ani' } as never;

    const before = new Date();
    const outcome = await runImport.applySettingsImport(doc as never, IMPORTER_ID);

    const profiles = await prisma.userTasteProfile.findMany({ orderBy: { userId: 'asc' }, select: { userId: true, builtAt: true, markedAt: true } });
    expect(profiles.map(({ userId, builtAt }) => ({ userId, builtAt }))).toEqual([
      { userId: 'member-1', builtAt: new Date(0) },
      { userId: 'other-1', builtAt: built },
    ]);
    // A rebuild under way tells a mark that landed meanwhile by this time.
    expect(profiles[0].markedAt!.getTime()).toBeGreaterThanOrEqual(before.getTime());
    expect(profiles[1].markedAt).toBeNull();
    // Their composed rails are dropped once the import has committed.
    expect(outcome.followUps.recommendationUserIds).toEqual(['member-1']);
  });

  it("ends every calendar feed link of an existing user when the import changes their status, and keeps them otherwise", async () => {
    await prisma.user.create({ data: { id: 'member-1', username: 'member', displayName: 'Member', role: 'member', template: 'member' } });
    await prisma.calendarFeedToken.createMany({ data: [
      { userId: 'member-1', name: 'Calendar', tokenHash: 'a'.repeat(64) },
      { userId: 'member-1', name: 'Movies', type: 'movie', tokenHash: 'b'.repeat(64) },
    ] });

    await runImport.applySettingsImport(fullDocument() as never, IMPORTER_ID);
    expect(await prisma.calendarFeedToken.count({ where: { userId: 'member-1' } })).toBe(2);

    const doc = fullDocument();
    doc.users.accounts[0].status = 'disabled';
    await runImport.applySettingsImport(doc as never, IMPORTER_ID);
    expect(await prisma.calendarFeedToken.count({ where: { userId: 'member-1' } })).toBe(0);
  });

  it("ends an existing user's calendar feed link when the import takes calendar.view away", async () => {
    await prisma.user.create({ data: { id: 'member-1', username: 'member', displayName: 'Member', role: 'member', template: 'member' } });
    await prisma.calendarFeedToken.create({ data: { userId: 'member-1', name: 'Calendar', tokenHash: 'a'.repeat(64) } });

    const doc = fullDocument();
    doc.users.accounts[0].permissions = { 'calendar.view': false } as never;
    await runImport.applySettingsImport(doc as never, IMPORTER_ID);
    expect(await prisma.calendarFeedToken.count({ where: { userId: 'member-1' } })).toBe(0);
  });

  it("carries an older export's music.delete override over to music.manageFiles", async () => {
    const doc = fullDocument();
    doc.users.accounts[0].permissions = { 'music.delete': true } as never;
    await runImport.applySettingsImport(doc as never, IMPORTER_ID);
    const user = await prisma.user.findUniqueOrThrow({ where: { username: 'member' } });
    expect(user.permissions).toEqual({ 'music.delete': true, 'music.manageFiles': true });
  });

  it('leaves music.manageFiles at its default for a newer export that grants only music.delete', async () => {
    const doc = fullDocument();
    doc.users.accounts[0].permissions = { 'music.delete': true } as never;
    (doc.users as { musicManageFiles?: true }).musicManageFiles = true;
    await runImport.applySettingsImport(doc as never, IMPORTER_ID);
    const user = await prisma.user.findUniqueOrThrow({ where: { username: 'member' } });
    expect(user.permissions).toEqual({ 'music.delete': true });
  });

  it("a new Jellyfin address signs out every Jellyfin-linked account but the importer's session; the same one signs out nobody", async () => {
    await prisma.serviceConnection.create({ data: { type: 'JELLYFIN', label: 'Jellyfin', url: 'http://jellyfin.lan:8096', apiKey: 'old-key' } });
    await prisma.user.update({ where: { id: IMPORTER_ID }, data: { jellyfinUserId: 'jf-importer' } });
    await prisma.user.create({ data: { id: 'linked', username: 'linked', displayName: 'Linked', jellyfinUserId: 'jf-linked', jellyfinToken: 'enc:v1:old-server-token' } });
    await prisma.user.create({ data: { id: 'local', username: 'local', displayName: 'Local' } });
    await prisma.session.createMany({ data: [
      { id: 'keep', userId: IMPORTER_ID }, { id: 'importer-other', userId: IMPORTER_ID },
      { id: 'linked-1', userId: 'linked' }, { id: 'linked-2', userId: 'linked' }, { id: 'local-1', userId: 'local' },
    ] });
    const revoked = async () => (await prisma.session.findMany({ where: { revokedAt: { not: null } }, orderBy: { id: 'asc' } })).map((r) => r.id);

    const same = await runImport.applySettingsImport({
      serviceConnections: [{ type: 'JELLYFIN', label: 'Jellyfin', url: 'http://jellyfin.lan:8096/' }],
    } as never, IMPORTER_ID, 'keep');
    expect(same.jellyfinSignOut).toBeNull();
    expect(await revoked()).toEqual([]);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: 'linked' } })).jellyfinToken).toBe('enc:v1:old-server-token');

    const moved = await runImport.applySettingsImport({
      serviceConnections: [{ type: 'JELLYFIN', label: 'Jellyfin', url: 'http://other.lan:8096', apiKey: 'new-key' }],
    } as never, IMPORTER_ID, 'keep');
    expect(moved.jellyfinSignOut).toEqual({ sessions: 3, accounts: 2 });
    expect(await revoked()).toEqual(['importer-other', 'linked-1', 'linked-2']);
    expect((await prisma.serviceConnection.findFirstOrThrow({ where: { type: 'JELLYFIN' } })).url).toBe('http://other.lan:8096');
    // Its Jellyfin token was for the old server.
    expect((await prisma.user.findUniqueOrThrow({ where: { id: 'linked' } })).jellyfinToken).toBeNull();
  });

  it.each(['save', 'reorder'] as const)('and a Download Cleaner rule %s at the same time wait for each other instead of deadlocking', async (what) => {
    const [{ POST: saveAll }, { POST: reorder }] = await Promise.all([
      import('@/app/api/cleanup/download/save-all/route'), import('@/app/api/cleanup/download/seeding-rules/reorder/route'),
    ]);
    await prisma.downloadCleanerConfig.create({ data: { id: 'singleton' } });
    // On the page the second id comes first.
    const rules = await Promise.all(['b', 'a'].map((id, priority) => prisma.seedingRule.create({
      data: { id, name: id, enabled: true, priority, categories: ['radarr'], privacyType: 'both', maxRatio: 1 },
    })));
    const post = (body: unknown) => new NextRequest('http://localhost/', { method: 'POST', body: JSON.stringify(body) });
    const change = () => (what === 'save'
      ? saveAll(post({ config: { enabled: false, intervalMinutes: 60, autoRunMode: 'disabled' }, seedingRules: rules }))
      : reorder(post({ orderedIds: ['b', 'a'] })));
    const waiting = (count: number) => vi.waitFor(async () => {
      const [{ n }] = await prisma.$queryRaw<{ n: bigint }[]>`
        SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`;
      expect(Number(n)).toBe(count);
    }, { timeout: 5_000 });

    // Both start while a row they need is taken, the import first.
    let pending!: Promise<unknown>[];
    await prisma.$transaction(async (tx) => {
      if (what === 'save') await tx.$executeRaw`SELECT 1 FROM "DownloadCleanerConfig" FOR UPDATE`;
      else await tx.$executeRaw`SELECT 1 FROM "SeedingRule" WHERE "id" = 'a' FOR UPDATE`;
      const imported = runImport.applySettingsImport({ cleanup: fullDocument().cleanup } as never, IMPORTER_ID);
      imported.catch(() => {});
      await waiting(1);
      // The import replaced the rules it changes, so it may be refused; not for a deadlock.
      const changed = change().then(() => 'changed', String);
      await waiting(2);
      pending = [imported, changed];
    }, { timeout: 15_000 });

    const [, changed] = await Promise.all(pending);
    expect(changed).not.toMatch(/deadlock|40P01|P2034/i);
    expect((await prisma.seedingRule.findMany()).map((row) => row.name)).toEqual(['Seeded']);
  }, 30_000);

  it('imports as many user accounts as the document limits allow within the transaction timeout', async () => {
    const { validateSettingsImportComplexity } = await import('@/lib/settings-import-validation');
    const account = (i: number) => ({
      id: `bulk-user-${i}`, username: `user${i}`, displayName: `User ${i}`, role: 'member', status: 'active',
      template: 'member', permissions: {}, jellyfinUserId: null, seerrUserId: null, settings: null, anilist: null,
    });
    const doc = { users: { accounts: Array.from({ length: 4_000 }, (_, i) => account(i)) } };
    expect(validateSettingsImportComplexity(doc)).toBeNull();

    const started = performance.now();
    const outcome = await runImport.applySettingsImport(doc as never, IMPORTER_ID);
    const firstMs = performance.now() - started;
    const again = performance.now();
    await runImport.applySettingsImport(doc as never, IMPORTER_ID);
    console.log(`[benchmark] 4,000 accounts: ${Math.round(firstMs)} ms created, ${Math.round(performance.now() - again)} ms re-imported`);

    expect(outcome.applied.users).toBe(4_000);
  }, 180_000);

  it('imports a document at the size limits within the transaction timeout', async () => {
    const { validateSettingsImportComplexity } = await import('@/lib/settings-import-validation');
    const doc = {
      ...fullDocument(),
      watchlist: { items: Array.from({ length: 1700 }, (_, i) => watchlistItem(i, ['a', 'b'])), tags: [] },
      scheduledAlerts: { alerts: Array.from({ length: 800 }, (_, i) => alert(i)) },
      animeMappings: { mappings: Array.from({ length: 900 }, (_, i) => mapping(i)) },
    };
    expect(validateSettingsImportComplexity(doc)).toBeNull();

    const started = performance.now();
    const outcome = await runImport.applySettingsImport(doc as never, IMPORTER_ID);
    const firstMs = performance.now() - started;
    const again = performance.now();
    await runImport.applySettingsImport(doc as never, IMPORTER_ID);
    const secondMs = performance.now() - again;
    console.log(`[benchmark] near-limit import: ${Math.round(firstMs)} ms into an empty database, ${Math.round(secondMs)} ms re-imported`);

    expect(outcome.applied).toMatchObject({ watchlistItems: 1700, scheduledAlerts: 800, animeMappings: 900 });
  }, 120_000);
});
