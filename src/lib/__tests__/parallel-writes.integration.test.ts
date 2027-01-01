import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { PrismaClient, type User } from '@prisma/client';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const url = process.env.TWITCH_QUEUE_TEST_DATABASE_URL;
const enabled = Boolean(url?.endsWith('/helprr_migration_test'));
// Enough connections for the calls below to really overlap.
const pooled = enabled ? new URL(url!) : null;
pooled?.searchParams.set('connection_limit', '20');
const prisma = pooled ? new PrismaClient({ datasources: { db: { url: pooled.href } } }) : null;

const mocks = vi.hoisted(() => ({
  user: null as unknown,
  session: null as unknown,
  seerrUrl: '',
  notify: vi.fn(async (event: { eventType: string; title: string }): Promise<unknown> => event),
}));

vi.mock('@/lib/db', () => ({ get prisma() { return prisma; } }));
vi.mock('@/lib/auth', () => {
  const allowed = async () => ({ ok: true, user: mocks.user, session: mocks.session });
  return { requireUser: allowed, requireAdmin: allowed, requireUserCapability: allowed, currentSessionIsTrusted: async () => false };
});
vi.mock('@/lib/api-logger', () => ({ withApiLogging: (handler: unknown) => handler }));
vi.mock('@/lib/security-audit', () => ({ recordSecurityEvent: vi.fn() }));
vi.mock('@/lib/notification-service', () => ({ notifyEvent: mocks.notify }));
vi.mock('@/lib/cache/dashboard-layout-cache', () => ({ invalidateLayoutCache: vi.fn(), getActiveLayoutCached: vi.fn() }));
vi.mock('@/lib/service-helpers', async () => {
  const { SeerrClient } = await import('@/lib/seerr-client');
  return { getSeerrClient: async () => new SeerrClient(mocks.seerrUrl, 'key') };
});
vi.mock('@/lib/anilist-client', async (original) => ({
  ...(await original<object>()),
  getAnimeDetail: async (id: number) => ({ id, format: 'TV', title: { romaji: `Show ${id}` }, coverImage: {}, relations: { edges: [] } }),
}));

import { POST as createFeedLink } from '@/app/api/calendar/feed-token/route';
import { DELETE as deleteSeedingRule } from '@/app/api/cleanup/download/seeding-rules/[id]/route';
import { DELETE as deleteSlowRule } from '@/app/api/cleanup/queue/slow-rules/[id]/route';
import { DELETE as deleteStallRule } from '@/app/api/cleanup/queue/stall-rules/[id]/route';
import { POST as createApiToken } from '@/app/api/me/api-tokens/route';
import { POST as createChannel } from '@/app/api/notifications/channels/route';
import { DELETE as declineRequest } from '@/app/api/seerr/pending-requests/[id]/route';
import { POST as approveRequest } from '@/app/api/seerr/pending-requests/[id]/approve/route';
import { POST as addToWatchlist } from '@/app/api/watchlist/route';
import { addManualEntry } from '@/lib/anilist-series-mapping';
import { MAX_API_TOKENS } from '@/lib/api-tokens';
import { MAX_FEED_LINKS } from '@/lib/calendar-feed/token';
import { loadDownloadCleanerConfig, loadSeedingRules, runDownloadCleanerCycle, saveDownloadCleanerConfig } from '@/lib/cleanup/download-cleaner';
import { loadQueueCleanerConfig } from '@/lib/cleanup/queue-cleaner';
import { createLayout, deleteLayout, listLayouts, MAX_LAYOUTS } from '@/lib/dashboard-layouts';
import { MAX_CHANNELS_PER_USER } from '@/lib/notification-channels/catalog';
import { checkScheduledAlerts } from '@/lib/scheduled-alerts/delivery';
import type { SonarrSeries } from '@/types';

const request = (body?: unknown, method = 'POST') => new NextRequest('http://localhost/api/test', {
  method,
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
const withId = (id: string) => ({ params: Promise.resolve({ id }) });
const times = <T>(count: number, run: (index: number) => Promise<T>) => Promise.all(Array.from({ length: count }, (_, index) => run(index)));
const statuses = (responses: Response[]) => responses.map((response) => response.status).sort();

// Two phones, a double tap or a burst: only real PostgreSQL shows what they do to each other.
// Needs a migrated, disposable database; skipped without one.
describe.skipIf(!enabled)('writes that arrive at the same moment', () => {
  const db = prisma!;
  let user: User;
  let server: Server;
  let seerrStatus = 201;
  let sentToSeerr = 0;
  /** Seerr takes the title once, as the real one does. */
  let takesOnce = false;

  const clear = async () => {
    await db.user.deleteMany({ where: { username: { startsWith: 'parallel-' } } });
    await db.seedingRule.deleteMany();
    await db.downloadCleanerConfig.deleteMany();
    await db.queueCleanerConfig.deleteMany();
    await db.aniListSeriesMapping.deleteMany({ where: { sonarrInstanceId: 'parallel' } });
  };

  beforeAll(async () => {
    // Channel secrets are encrypted with it.
    vi.stubEnv('JWT_SECRET', 'parallel-writes-test-secret-long-enough-for-aes');
    server = createServer((req, res) => {
      if (req.method === 'POST') sentToSeerr += 1;
      req.resume();
      if (takesOnce && (req.method === 'GET' || sentToSeerr > 1)) {
        res.writeHead(req.method === 'GET' ? 200 : 409, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(req.method === 'GET' ? { mediaInfo: { status: 3, requests: [{ status: 2, is4k: false }] } } : { message: 'Exists' }));
        return;
      }
      setTimeout(() => {
        res.writeHead(seerrStatus, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(seerrStatus < 400 ? { id: sentToSeerr, status: 2, media: {} } : { message: 'No' }));
      }, 50);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    mocks.seerrUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    // Opens every connection first, or the calls would queue up behind the first one.
    await times(20, () => db.$queryRaw`SELECT 1 AS one FROM pg_sleep(0.2)`);
  });
  beforeEach(async () => {
    await clear();
    user = await db.user.create({ data: { username: 'parallel-user', displayName: 'P', role: 'admin', template: 'admin', status: 'active' } });
    mocks.user = user;
    mocks.session = await db.session.create({ data: { userId: user.id } });
    mocks.notify.mockReset().mockImplementation(async (event) => event);
    seerrStatus = 201;
    sentToSeerr = 0;
    takesOnce = false;
  });
  afterAll(async () => {
    await clear();
    server.close();
    await db.$disconnect();
  });

  describe('a parked request', () => {
    const park = async () => {
      const member = await db.user.create({ data: { username: `parallel-${crypto.randomUUID()}`, displayName: 'M' } });
      return db.pendingRequest.create({ data: { userId: member.id, mediaType: 'movie', tmdbId: 5, title: 'T' } });
    };
    const notified = () => mocks.notify.mock.calls.map(([event]) => event.eventType);

    it('reaches Seerr once when it is approved twice', async () => {
      const { id } = await park();
      expect(statuses(await times(2, () => approveRequest(request({}), withId(id))))).toEqual([200, 409]);
      expect(sentToSeerr).toBe(1);
      expect(notified()).toEqual(['requestApproved']);
    });

    it("settles another member's for the same title, and answers each member once when both are approved at once", async () => {
      await park();
      const { id } = await park();
      expect((await approveRequest(request({}), withId(id))).status).toBe(200);
      expect(await db.pendingRequest.count()).toBe(0);
      expect(notified()).toEqual(['requestApproved', 'requestApproved']);

      mocks.notify.mockClear();
      sentToSeerr = 0;
      takesOnce = true;
      const both = [await park(), await park()];
      expect((await Promise.all(both.map((row) => approveRequest(request({}), withId(row.id))))).map((res) => res.status)).toEqual([200, 200]);
      expect(sentToSeerr).toBe(2);
      expect(await db.pendingRequest.count()).toBe(0);
      expect(mocks.notify.mock.calls.map(([event]) => (event as unknown as { ownerUserId: string }).ownerUserId).sort()).toEqual(both.map((row) => row.userId).sort());
    });

    it('is approved or declined, never both', async () => {
      const { id } = await park();
      const approving = approveRequest(request({}), withId(id));
      await vi.waitFor(() => expect(sentToSeerr).toBe(1), { interval: 2 });
      const declined = await declineRequest(request(undefined, 'DELETE'), withId(id));
      expect([(await approving).status, declined.status]).toEqual([200, 409]);
      expect(notified()).toEqual(['requestApproved']);
    });

    it('stays for another try when Seerr refuses it', async () => {
      const { id } = await park();
      seerrStatus = 409;
      expect((await approveRequest(request({}), withId(id))).status).toBe(409);
      expect(await db.pendingRequest.count({ where: { id } })).toBe(1);
      expect(notified()).toEqual([]);
    });

    it('is declined once', async () => {
      const { id } = await park();
      expect(statuses(await times(2, () => declineRequest(request(undefined, 'DELETE'), withId(id))))).toEqual([200, 409]);
      expect(notified()).toEqual(['requestDeclined']);
    });
  });

  describe('the "remove imported" rule', () => {
    const systemRules = async () => (await loadSeedingRules()).filter((rule) => rule.isSystem);

    it('is made once, and follows the setting afterwards', async () => {
      const config = { ...(await loadDownloadCleanerConfig()), autoRemoveImportedEnabled: true, autoRemoveImportedDeleteFiles: true };
      await times(6, () => saveDownloadCleanerConfig(config));
      expect(await systemRules()).toHaveLength(1);
      await saveDownloadCleanerConfig({ ...config, autoRemoveImportedDeleteFiles: false });
      expect((await systemRules()).map((rule) => rule.deleteSourceFiles)).toEqual([false]);
    });

    it('is not put back by a run that read the setting before it was turned off', async () => {
      const config = { ...(await loadDownloadCleanerConfig()), enabled: true, autoRemoveImportedEnabled: true };
      await saveDownloadCleanerConfig(config);
      for (let round = 0; round < 10; round += 1) {
        await saveDownloadCleanerConfig(config);
        await Promise.all([
          saveDownloadCleanerConfig({ ...config, autoRemoveImportedEnabled: false }),
          runDownloadCleanerCycle({ dryRun: true, triggeredBy: 'manual', actor: { id: user.id, username: user.username } }),
        ]);
        expect(await systemRules()).toEqual([]);
      }
    });

    it('loses the copies an earlier race left', async () => {
      const config = await loadDownloadCleanerConfig();
      const copies = () => db.seedingRule.createMany({ data: [1, 2, 3].map((n) => ({ name: `copy ${n}`, isSystem: true, deleteSourceFiles: true })) });
      await copies();
      await saveDownloadCleanerConfig({ ...config, autoRemoveImportedEnabled: true, autoRemoveImportedDeleteFiles: false });
      expect((await systemRules()).map((rule) => rule.deleteSourceFiles)).toEqual([false]);
      await copies();
      await saveDownloadCleanerConfig({ ...config, autoRemoveImportedEnabled: false });
      expect(await systemRules()).toEqual([]);
    });
  });

  it('reads the cleaner settings for the first time from two places', async () => {
    await expect(times(6, () => loadQueueCleanerConfig())).resolves.toHaveLength(6);
    await expect(times(6, () => loadDownloadCleanerConfig())).resolves.toHaveLength(6);
  });

  it('adds a title to the watchlist once, and both taps succeed', async () => {
    const title = { source: 'TMDB', externalId: '5', mediaType: 'movie', title: 'T' };
    for (const body of [title, { ...title, externalId: '6', tags: ['a', 'b'] }]) {
      expect(statuses(await times(8, () => addToWatchlist(request(body))))).toEqual(Array(8).fill(200));
    }
    expect(await db.watchlistItem.count({ where: { userId: user.id } })).toBe(2);
  });

  it('gives a new member both starting layouts and both defaults, whoever asks first', async () => {
    for (let round = 0; round < 5; round += 1) {
      await db.dashboardLayout.deleteMany({ where: { userId: user.id } });
      await db.userSettings.deleteMany({ where: { userId: user.id } });
      const seen = await times(6, async (index) => {
        await new Promise((resolve) => setTimeout(resolve, index * 2));
        return listLayouts(user.id);
      });
      expect(seen.map((list) => [list.layouts.length, Boolean(list.defaultDesktopLayoutId), Boolean(list.defaultMobileLayoutId)]))
        .toEqual(Array(6).fill([2, true, true]));
    }
  });

  // Resolves to the status of a refusal, whether the call answers or throws it.
  const layout = (n: number) => createLayout({ name: `l${n}`, widgets: [] }, user.id).then(() => 200, (error) => error.status);
  it.each<[string, number, number, (n: number) => Promise<Response | number>, () => Promise<number>]>([
    ['calendar links', MAX_FEED_LINKS, 409, (n) => createFeedLink(request({ name: `f${n}`, filters: {} })), () => db.calendarFeedToken.count({ where: { userId: user.id } })],
    ['API tokens', MAX_API_TOKENS, 409, (n) => createApiToken(request({ name: `t${n}`, scopes: ['activity.view'] })), () => db.apiToken.count({ where: { userId: user.id } })],
    ['channels', MAX_CHANNELS_PER_USER, 400, (n) => createChannel(request({
      type: 'ntfy', name: `c${n}`, config: { serverUrl: 'https://ntfy.sh' }, secrets: { topic: 'abc' },
    })), () => db.notificationChannel.count({ where: { userId: user.id } })],
    ['layouts', MAX_LAYOUTS, 400, layout, () => db.dashboardLayout.count({ where: { userId: user.id } })],
  ])('makes no more %s than the limit in a burst', async (_name, limit, refusal, create, count) => {
    const answers = (await times(40, create)).map((answer) => (typeof answer === 'number' ? answer : answer.status));
    expect(await count()).toBe(limit);
    expect(answers.filter((status) => status === refusal)).toHaveLength(40 - limit);
  });

  it('answers a second delete with "not found", not an error', async () => {
    const context = async (row: Promise<{ id: string }>) => withId((await row).id);
    const seeding = await context(db.seedingRule.create({ data: { name: 'r' } }));
    const stall = await context(db.stallRule.create({ data: { name: 'r' } }));
    const slow = await context(db.slowRule.create({ data: { name: 'r' } }));
    const deletes = [
      () => deleteSeedingRule(request(undefined, 'DELETE'), seeding),
      () => deleteStallRule(request(undefined, 'DELETE'), stall),
      () => deleteSlowRule(request(undefined, 'DELETE'), slow),
    ];
    for (const remove of deletes) expect(statuses(await times(2, remove))).toEqual([200, 404]);

    const layout = await createLayout({ name: 'gone', widgets: [] }, user.id);
    const results = await Promise.allSettled([1, 2].map(() => deleteLayout(layout.id, user.id)));
    const refused = results.flatMap((result) => (result.status === 'rejected' ? [result.reason.status] : []));
    expect(refused).toEqual([404]);
  });

  it('links two AniList titles to a series with one of them first', async () => {
    const series = { id: 7, title: 'Show', year: 2020, seriesType: 'anime' } as SonarrSeries;
    await Promise.all([101, 102, 103].map((id) => addManualEntry(series, 'parallel', id)));
    const entries = await db.aniListSeriesMappingEntry.findMany({ where: { mapping: { sonarrInstanceId: 'parallel' } } });
    expect(entries).toHaveLength(3);
    expect(entries.filter((entry) => entry.isPrimary)).toHaveLength(1);
    expect(entries.map((entry) => entry.order).sort()).toEqual([0, 1, 2]);
  });

  it('sends the other reminders when an alert is deleted while its own goes out', async () => {
    const remind = async (name: string, minutesAgo: number) => {
      const alert = await db.scheduledAlert.create({
        data: { userId: user.id, title: name, source: 'TMDB', externalId: name, mediaType: 'movie', scope: 'movie', scheduleMode: 'exact', timeZone: 'UTC' },
      });
      await db.scheduledAlertOccurrence.create({
        data: { alertId: alert.id, title: name, targetKey: name, releaseKind: 'custom', notifyAt: new Date(Date.now() - minutesAgo * 60_000) },
      });
      return alert.id;
    };
    const first = await remind('first', 2);
    await remind('second', 1);
    mocks.notify.mockImplementation(async (event) => {
      if (event.title === 'first') await db.scheduledAlert.delete({ where: { id: first } });
      return event;
    });
    await checkScheduledAlerts();
    expect(mocks.notify.mock.calls.map(([event]) => event.title)).toEqual(['first', 'second']);
  });
});
