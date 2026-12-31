import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ stored: {} as Record<string, unknown>, upsert: vi.fn() }));
vi.mock('@/lib/auth', () => ({ requireUserCapability: async () => ({ ok: true, user: { id: 'u1', username: 'owner' } }) }));
vi.mock('@/lib/api-logger', () => ({ withApiLogging: (handler: unknown) => handler }));
vi.mock('@/lib/cleanup/scheduler', () => ({ restartQueueCleaner: async () => {} }));
vi.mock('@/lib/notification-service', () => ({ notifyEvent: vi.fn() }));
vi.mock('@/lib/service-helpers', () => ({}));
vi.mock('@/lib/db', () => {
  const prisma = {
    queueCleanerConfig: { findUnique: async () => mocks.stored, upsert: mocks.upsert },
    stallRule: { findMany: async () => [] },
    slowRule: { findMany: async () => [] },
    $executeRaw: async () => 0,
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma),
  };
  return { prisma };
});

import { PUT } from './config/route';
import * as saveAll from './save-all/route';

const save = (saveAll as unknown as Record<string, typeof PUT>).POST ?? (saveAll as unknown as Record<string, typeof PUT>).PUT;
const call = (handler: typeof PUT, body: unknown) => (handler as (req: NextRequest) => Promise<Response>)(
  new NextRequest('http://helprr/api', { method: 'PUT', body: JSON.stringify(body) }),
);
const config = { enabled: true, intervalMinutes: 5, autoRunMode: 'disabled', downloadingMetadataMaxStrikes: 3 };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.stored = { ...config, ignoredDownloads: [], processNoContentId: false, failedImport: {}, reSearchAfterRemoval: true, includeSonarr: true, includeRadarr: true, includeLidarr: true, removeUnknownPrivacyMetadata: false };
});

describe.each([
  ['config', (value: Record<string, unknown>) => call(PUT, value)],
  ['save-all', (value: Record<string, unknown>) => call(save, { config: value, stallRules: [], slowRules: [] })],
])('removing magnets of unknown privacy, saved through %s', (_name, send) => {
  async function saved(sent: Record<string, unknown>) {
    expect((await send({ ...config, ...sent })).status).toBe(200);
    const { create, update } = mocks.upsert.mock.calls[0][0];
    expect(create.removeUnknownPrivacyMetadata).toBe(update.removeUnknownPrivacyMetadata);
    return update.removeUnknownPrivacyMetadata;
  }

  it('turns on only by a real true', async () => {
    expect(await saved({ removeUnknownPrivacyMetadata: true })).toBe(true);
  });
  it('stays off for anything else', async () => {
    expect(await saved({ removeUnknownPrivacyMetadata: 'true' })).toBe(false);
  });
  it('keeps what is stored when an older cached app leaves it out', async () => {
    mocks.stored.removeUnknownPrivacyMetadata = true;
    expect(await saved({})).toBe(true);
  });
  it('turns off', async () => {
    mocks.stored.removeUnknownPrivacyMetadata = true;
    expect(await saved({ removeUnknownPrivacyMetadata: false })).toBe(false);
  });
});
