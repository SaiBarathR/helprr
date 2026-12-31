import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/db', () => ({ prisma: {} }));
vi.mock('@/lib/auth', () => ({ requireAuth: vi.fn(async () => null), requireAdmin: vi.fn() }));
vi.mock('@/lib/polling-service', () => ({ pollingService: {} }));
vi.mock('@/lib/cache/admin', () => ({ disableCachingAndPurgeCaches: vi.fn() }));
vi.mock('@/lib/cache/state', () => ({ setCachedAnilistTtlSettings: vi.fn(), setCachedCacheImagesEnabled: vi.fn() }));
vi.mock('@/lib/logger', () => ({ configureLogger: vi.fn() }));
vi.mock('@/lib/api-logger', () => ({ configureApiLogging: vi.fn(), withApiLogging: (handler: unknown) => handler }));
vi.mock('@/lib/app-settings', () => ({
  getOrCreateAppSettings: vi.fn(async () => ({
    id: 'singleton',
    pollingIntervalSecs: 30,
    lastDatabaseBackupAt: new Date('2026-11-04T03:00:00.000Z'),
    databaseBackupSchedule: 'daily',
    databaseBackupHour: 3,
    databaseBackupDayOfWeek: 0,
    databaseBackupKeep: 7,
    databaseBackupAlertDays: 7,
    databaseBackupScheduledAt: new Date('2026-11-04T03:00:00.000Z'),
    databaseBackupAlertedAt: null,
    diskThresholds: [{ diskId: 'd1', label: 'Media', path: '/mnt/media', minFreeGb: 10, enabled: true }],
    diskAlertState: { d1: { below: true, lastAlertAt: null } },
    qbtBandwidthSchedule: { enabled: true, rules: [] },
  })),
}));

const { GET } = await import('@/app/api/settings/route');

describe('GET /api/settings', () => {
  it('leaves out the database backup time and schedule, which are for admins only', async () => {
    const body = await (await (GET as () => Promise<Response>)()).json();
    expect(body.pollingIntervalSecs).toBe(30);
    expect(Object.keys(body).filter((key) => /databaseBackup/i.test(key))).toEqual([]);
  });

  it('leaves out the low-space alerts (they name server paths) and the bandwidth schedule, which have their own closed routes', async () => {
    const text = await (await (GET as () => Promise<Response>)()).text();
    expect(text).not.toContain('/mnt/media');
    expect(Object.keys(JSON.parse(text)).filter((key) => /^disk|bandwidth/i.test(key))).toEqual([]);
  });
});
