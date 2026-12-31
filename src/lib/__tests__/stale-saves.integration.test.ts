import { type Prisma, PrismaClient, type User } from '@prisma/client';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const url = process.env.TWITCH_QUEUE_TEST_DATABASE_URL;
const enabled = Boolean(url?.endsWith('/helprr_migration_test'));
const prisma = enabled ? new PrismaClient({ datasources: { db: { url } } }) : null;

const mocks = vi.hoisted(() => ({ user: null as unknown, settingsAudit: vi.fn(), securityAudit: vi.fn(), stepUp: vi.fn(async () => null) }));

vi.mock('@/lib/db', () => ({ get prisma() { return prisma; } }));
vi.mock('@/lib/auth', () => {
  const allowed = async () => ({ ok: true, user: mocks.user });
  return { requireUser: allowed, requireAdmin: allowed, requireUserCapability: allowed, requireUserAnyCapability: allowed };
});
vi.mock('@/lib/api-logger', () => ({ withApiLogging: (handler: unknown) => handler }));
vi.mock('@/lib/security-audit', async (original) => ({ ...await original<object>(), recordSecurityEvent: mocks.securityAudit, recordSettingsUpdated: mocks.settingsAudit }));
vi.mock('@/lib/server/confirm-password', () => ({ confirmAdminStepUp: mocks.stepUp }));
vi.mock('@/lib/cleanup/scheduler', () => ({ restartQueueCleaner: vi.fn(), restartDownloadCleaner: vi.fn() }));
vi.mock('@/lib/notification-service', () => ({ notifyEvent: vi.fn() }));
vi.mock('@/lib/service-helpers', () => ({}));

import * as downloadConfig from '@/app/api/cleanup/download/config/route';
import * as downloadSave from '@/app/api/cleanup/download/save-all/route';
import * as seedingRules from '@/app/api/cleanup/download/seeding-rules/route';
import * as libraryConfig from '@/app/api/cleanup/library/config/route';
import * as queueConfig from '@/app/api/cleanup/queue/config/route';
import * as queueSave from '@/app/api/cleanup/queue/save-all/route';
import * as slowRules from '@/app/api/cleanup/queue/slow-rules/route';
import * as stallRules from '@/app/api/cleanup/queue/stall-rules/route';
import * as bandwidth from '@/app/api/qbittorrent/bandwidth-schedule/route';
import * as thresholds from '@/app/api/settings/disk-thresholds/route';
import * as twitchPolicies from '@/app/api/twitch/policies/route';
import * as permissionsRoute from '@/app/api/users/[id]/permissions/route';
import * as userRoute from '@/app/api/users/[id]/route';
import * as youtubePolicies from '@/app/api/youtube/policies/route';

const originalStringify = JSON.stringify;
type Tx = Prisma.TransactionClient;
type Json = Record<string, unknown>;
type Handler = (request: NextRequest, context?: unknown) => Promise<Response>;
const call = (handler: unknown, body?: unknown, query = '', context?: unknown) => (handler as Handler)(
  new NextRequest(`http://localhost/api/test${query}`, { method: 'POST', ...(body === undefined ? {} : { body: JSON.stringify(body) }) }),
  context,
);
const read = async <T = Json>(handler: unknown, query = '', context?: unknown) => (await (await call(handler, undefined, query, context)).json()) as T;

const bandwidthRule = (name: string) => ({
  id: name, name, enabled: true, daysOfWeek: [1, 2], startHour: 8, startMinute: 0, endHour: 9, endMinute: 0,
  downloadLimitKbps: 5000, uploadLimitKbps: 0, target: 'global',
});

/**
 * A page that saves a whole document. `open` reads it as the page does, and `save` sends one change on top of
 * what was opened. Each `field` is a change of its own, so a save from an older page would undo another one.
 */
interface Page {
  open: () => Promise<Json>;
  save: (opened: Json, field: 0 | 1, checked?: boolean) => Promise<Response>;
}
const pages: Record<string, Page> = {
  'the Download Cleaner': {
    open: async () => ({ config: await read(downloadConfig.GET), seedingRules: await read(seedingRules.GET) }),
    save: (opened, field, checked = true) => call(downloadSave.POST, {
      config: { ...(opened.config as Json), ...(field === 0 ? { intervalMinutes: 77 } : {}) },
      seedingRules: (opened.seedingRules as Json[]).map((rule) => ({ ...rule, ...(field === 1 ? { maxRatio: 9 } : {}) })),
      ...(checked ? { loaded: opened } : {}),
    }),
  },
  'the Queue Cleaner': {
    open: async () => ({ config: await read(queueConfig.GET), stallRules: await read(stallRules.GET), slowRules: await read(slowRules.GET) }),
    save: (opened, field, checked = true) => call(queueSave.POST, {
      config: { ...(opened.config as Json), ...(field === 0 ? { intervalMinutes: 77 } : {}) },
      stallRules: opened.stallRules,
      slowRules: (opened.slowRules as Json[]).map((rule) => ({ ...rule, ...(field === 1 ? { maxStrikes: 9 } : {}) })),
      ...(checked ? { loaded: opened } : {}),
    }),
  },
  'Library cleanup': {
    open: () => read(libraryConfig.GET),
    save: (opened, field, checked = true) => call(libraryConfig.PUT, {
      ...opened, ...(field === 0 ? { keepTag: 'mine' } : { countdownDays: 77 }), ...(checked ? { loaded: opened } : {}),
    }),
  },
  'the bandwidth schedule': {
    open: async () => ({ rules: (await read<{ schedule: { rules: unknown[] } }>(bandwidth.GET)).schedule.rules }),
    save: ({ rules }, field, checked = true) => call(bandwidth.PUT, {
      rules: [...(rules as Json[]), bandwidthRule(`rule-${field}`)], ...(checked ? { loaded: rules } : {}),
    }),
  },
  'low-space alerts': {
    open: async () => ({ thresholds: (await read(thresholds.GET)).thresholds }),
    save: (opened, field, checked = true) => call(thresholds.PUT, {
      thresholds: [...(opened.thresholds as Json[]), { diskId: `disk-${field}`, label: '', path: '', minFreeGb: 5, enabled: true }],
      ...(checked ? { loaded: opened.thresholds } : {}),
    }),
  },
  ...Object.fromEntries(([['Twitch', twitchPolicies], ['YouTube', youtubePolicies]] as const).flatMap(([name, route]) => {
    const change = (field: 0 | 1) => (field === 0 ? { keepLatest: 7 } : { deleteAfterDays: 7 });
    const [id, stored] = name === 'Twitch' ? ['streamerId', 'streamer'] : ['channelId', 'channel'];
    const creator = `stale-${name}`;
    return [
      [`${name} rules for everyone`, {
        open: async () => {
          const { defaultPolicy, typePolicies } = await read(route.GET);
          return { policy: defaultPolicy, typePolicies };
        },
        save: (opened, field, checked = true) => call(route.PUT, {
          defaultPolicy: { ...(opened.policy as Json), ...change(field) }, typePolicies: opened.typePolicies, ...(checked ? { loaded: opened } : {}),
        }),
      } satisfies Page],
      [`${name} rules for one creator`, {
        open: async () => (await read(route.GET, `?${id}=${creator}`))[stored] as Json ?? { policy: {}, typePolicies: {} },
        save: (opened, field, checked = true) => call(route.PUT, {
          [id]: creator, policy: { ...(opened.policy as Json), ...change(field) }, typePolicies: opened.typePolicies, ...(checked ? { loaded: opened } : {}),
        }),
      } satisfies Page],
    ];
  })),
};

// Only real PostgreSQL shows that the check and the write are one step.
// Needs a migrated, disposable database; skipped without one.
describe.skipIf(!enabled)('a save from a page that is out of date', () => {
  const db = prisma!;

  const clear = async () => {
    await db.user.deleteMany({ where: { username: { startsWith: 'stale-' } } });
    await db.creator.deleteMany({ where: { id: { startsWith: 'stale-' } } });
    await db.seedingRule.deleteMany();
    await db.stallRule.deleteMany();
    await db.slowRule.deleteMany();
    await db.downloadCleanerConfig.deleteMany();
    await db.queueCleanerConfig.deleteMany();
    await db.libraryCleanupConfig.deleteMany();
    await db.appSettings.updateMany({ data: { qbtBandwidthSchedule: { rules: [] }, diskThresholds: [] } });
    await db.archiveSettings.updateMany({ data: { defaultPolicy: {}, typePolicies: {} } });
    await db.youtubeSettings.updateMany({ data: { defaultPolicy: {}, typePolicies: {} } });
  };
  beforeAll(async () => {
    // Opens the connections first, or the parallel saves would queue up behind one.
    await Promise.all(Array.from({ length: 5 }, () => db.$queryRaw`SELECT 1 AS one FROM pg_sleep(0.1)`));
  });
  beforeEach(async () => {
    await clear();
    mocks.settingsAudit.mockClear();
    mocks.securityAudit.mockClear();
    mocks.stepUp.mockClear();
    await db.seedingRule.createMany({ data: [{ name: 'a', categories: ['x'], maxRatio: 2, priority: 2 }, { name: 'b', categories: ['x'], maxRatio: 2, priority: 1 }] });
    await db.stallRule.create({ data: { name: 'a' } });
    await db.slowRule.createMany({ data: [{ name: 'a', minSpeedKbps: 5 }, { name: 'b', minSpeedKbps: 5 }] });
    for (const platform of ['Twitch', 'YouTube'] as const) {
      await db.creator.create({
        data: { id: `stale-${platform}`, platform: platform === 'Twitch' ? 'TWITCH' : 'YOUTUBE', externalId: `stale-${platform}`, login: 'x', folderName: 'x', displayName: 'X' },
      });
    }
  });
  afterAll(async () => {
    await clear();
    await db.$disconnect();
  });

  describe.each(Object.entries(pages))('%s', (_name, page) => {
    it('is refused and changes nothing', async () => {
      const older = await page.open();
      expect((await page.save(await page.open(), 0)).status).toBe(200);
      const stored = await page.open();
      mocks.settingsAudit.mockClear();

      const refused = await page.save(older, 1);
      expect(refused.status).toBe(409);
      expect((await refused.json()).error).toMatch(/changed since you opened them/);
      expect(await page.open()).toEqual(stored);
      expect(mocks.settingsAudit).not.toHaveBeenCalled();
      expect((await page.save(stored, 1)).status).toBe(200);
    });

    it('lets one of two saves at the same moment through', async () => {
      const opened = await page.open();
      const saves = await Promise.all([page.save(opened, 0), page.save(opened, 1)]);
      expect(saves.map((response) => response.status).sort()).toEqual([200, 409]);
    });

    it('is not checked for a client that does not say what it loaded', async () => {
      const older = await page.open();
      await page.save(older, 0);
      expect((await page.save(older, 1, false)).status).toBe(200);
    });
  });

  it.each([
    ['Library cleanup', (tx: Tx) => tx.libraryCleanupConfig.updateMany({ data: { countdownDays: 5 } })],
    ['Twitch rules for one creator', (tx: Tx) => tx.creatorPolicy.updateMany({ data: { policy: { quality: 'best' } } })],
    ['YouTube rules for one creator', (tx: Tx) => tx.creatorPolicy.updateMany({ data: { policy: { quality: 'best' } } })],
  ])('%s: waits for a settings import that is writing, and is refused after it', async (name, write) => {
    const page = pages[name];
    await page.save(await page.open(), 0);
    const opened = await page.open();
    let refused: Promise<Response> | undefined;
    await db.$transaction(async (tx) => {
      await write(tx);
      refused = page.save(opened, 1);
      await new Promise((resolve) => setTimeout(resolve, 200));
    });
    expect((await refused!).status).toBe(409);
  });

  it.each(Object.keys(pages))('%s: refuses anything else it is given as loaded', async (name) => {
    const { open, save } = pages[name];
    const opened = await open();
    for (const loaded of [null, 'junk', 5, {}]) {
      const sent = vi.spyOn(JSON, 'stringify').mockImplementationOnce((body) => originalStringify({ ...body, loaded }));
      expect((await save(opened, 0)).status).toBe(409);
      sent.mockRestore();
    }
  });

  it.each([
    ['the Download Cleaner', seedingRules.POST, 'seedingRules', { name: 'new', enabled: true, priority: 0, categories: ['x'], maxRatio: 1, minSeedTimeHours: 0, maxSeedTimeHours: -1, privacyType: 'both' }],
    ['the Queue Cleaner', slowRules.POST, 'slowRules', { name: 'new', enabled: true, priority: 0, maxStrikes: 3, privacyType: 'both', minCompletionPercentage: 0, maxCompletionPercentage: 100, minSpeedKbps: 5, maxTimeHours: 0 }],
  ])('%s: a save works after a save, and after the page adds a rule itself', async (name, create, kind, rule) => {
    const page = pages[name];
    // As the pages do, without the note about the global switch.
    const answer = async (response: Response) => {
      expect(response.status).toBe(200);
      const saved = await response.json() as Json;
      delete saved.globalAutoRemoveDisabled;
      return saved;
    };
    const saved = await answer(await page.save(await page.open(), 0));
    // The page puts its new rule last, whatever its priority.
    const added = await answer(await call(create, rule));
    expect((await page.save({ ...saved, [kind]: [...(saved[kind] as Json[]), added] }, 1)).status).toBe(200);
  });

  describe('member permissions', () => {
    interface Permissions { template: string; effective: Record<string, boolean> }
    let member: User;
    const context = () => ({ params: Promise.resolve({ id: member.id }) });
    const open = async (): Promise<Permissions> => {
      const { template, effective } = await read<Permissions>(permissionsRoute.GET, '', context());
      return { template, effective };
    };
    const put = (body: unknown) => call(permissionsRoute.PUT, body, '', context());
    const turnOff = (opened: Permissions, cap: string) => put({ permissions: { ...opened.effective, [cap]: false }, loaded: opened });
    const audited = () => mocks.securityAudit.mock.calls.map(([, event]) => event.fields);

    beforeEach(async () => {
      member = await db.user.create({ data: { username: 'stale-member', displayName: 'M' } });
    });

    it('does not give back what another admin took away', async () => {
      const older = await open();
      expect(older.effective).toMatchObject({ 'jellyfin.view': true, 'music.view': true });
      expect((await turnOff(await open(), 'jellyfin.view')).status).toBe(200);

      const refused = await turnOff(older, 'music.view');
      expect(refused.status).toBe(409);
      expect((await open()).effective).toMatchObject({ 'jellyfin.view': false, 'music.view': true });
      expect(audited()).toEqual([['jellyfin.view']]);

      expect((await turnOff(await open(), 'music.view')).status).toBe(200);
      expect((await open()).effective).toMatchObject({ 'jellyfin.view': false, 'music.view': false });
      expect(audited()).toEqual([['jellyfin.view'], ['music.view']]);
    });

    it('nor by applying a template, and asks for no password first', async () => {
      const older = await open();
      await turnOff(older, 'jellyfin.view');
      for (const template of ['member', 'admin']) expect((await put({ template, loaded: older })).status).toBe(409);
      expect(mocks.stepUp).not.toHaveBeenCalled();
      expect((await open()).effective['jellyfin.view']).toBe(false);
    });

    it('saves again with what the last save answered', async () => {
      const { template, effective } = await (await turnOff(await open(), 'jellyfin.view')).json() as Permissions;
      expect((await turnOff({ template, effective }, 'music.view')).status).toBe(200);
    });

    it('lets one of two saves at the same moment through, and audits that one', async () => {
      const opened = await open();
      const saves = await Promise.all(['jellyfin.view', 'music.view'].map((cap) => turnOff(opened, cap)));
      expect(saves.map((response) => response.status).sort()).toEqual([200, 409]);
      expect(audited()).toHaveLength(1);
    });

    it('refuses anything else it is given as loaded', async () => {
      const { effective } = await open();
      for (const loaded of [null, '', {}, []]) expect((await put({ permissions: effective, loaded })).status).toBe(409);
    });

    it('is not checked for a client that does not say what it loaded', async () => {
      const older = await open();
      await turnOff(older, 'jellyfin.view');
      expect((await put({ permissions: { ...older.effective, 'music.view': false } })).status).toBe(200);
    });
  });

  // The dialog names only what was changed on it, so nothing else may be read from what it leaves out.
  describe('the details of a user', () => {
    const before = {
      username: 'stale-member', displayName: 'M', role: 'admin', status: 'active', template: 'admin', permissions: { 'music.view': false },
      jellyfinUserId: 'stale-jellyfin', seerrUserId: 'stale-seerr', passwordHash: 'stale-hash',
    } as const;
    const patch = async (body: unknown) => {
      const { id } = await db.user.create({ data: before });
      const response = await call(userRoute.PATCH, body, '', { params: Promise.resolve({ id }) });
      expect(response.status).toBe(200);
      return db.user.findUniqueOrThrow({ where: { id } });
    };
    const audited = () => mocks.securityAudit.mock.calls.map(([, event]) => event.fields);

    beforeEach(async () => {
      mocks.user = await db.user.create({ data: { username: 'stale-admin', displayName: 'A', role: 'admin' } });
    });

    it.each([
      ['a display name', { displayName: 'New' }, { displayName: 'New' }, [['displayName']]],
      ['a username', { username: 'stale-new' }, { username: 'stale-new' }, [['username']]],
      ['a cleared Jellyfin link', { jellyfinUserId: null }, { jellyfinUserId: null }, [['jellyfinUserId']]],
      ['a cleared Seerr link', { seerrUserId: null }, { seerrUserId: null }, [['seerrUserId']]],
      ['a picked role, which starts from its template', { role: 'member' }, { role: 'member', template: 'member', permissions: {} }, [['made member', 'template', 'permissions']]],
      ['nothing', {}, {}, []],
    ])('saves %s and leaves the rest alone', async (_name, body, changed, fields) => {
      expect(await patch(body)).toMatchObject({ ...before, ...changed });
      expect(audited()).toEqual(fields);
    });

    it('asks for the password for a way into another admin, not for a display name or a Seerr link', async () => {
      await patch({ displayName: 'New', seerrUserId: null });
      expect(mocks.stepUp).not.toHaveBeenCalled();
      for (const body of [{ username: 'stale-new' }, { jellyfinUserId: null }]) {
        await db.user.delete({ where: { jellyfinUserId: 'stale-jellyfin' } });
        await patch(body);
      }
      expect(mocks.stepUp).toHaveBeenCalledTimes(2);
    });
  });
});
