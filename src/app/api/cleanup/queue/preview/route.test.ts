import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { QueueItem } from '@/types';
import type { CleanupTorrent, LinkedArr, QueueDecision } from '@/lib/cleanup/types';

const mocks = vi.hoisted(() => ({
  runQueueCleanerCycle: vi.fn(),
  deleteTorrent: vi.fn(async () => {}),
  deleteQueueItem: vi.fn(async () => {}),
  listed: {} as Record<string, unknown>,
}));

vi.mock('@/lib/auth', () => ({ requireUserCapability: async () => ({ ok: true, user: { id: 'u1', username: 'owner' } }) }));
vi.mock('@/lib/api-logger', () => ({ withApiLogging: (handler: unknown) => handler }));
vi.mock('@/lib/cleanup/scheduler', () => ({ runQueueCleanerExclusive: (fn: () => Promise<unknown>) => fn() }));
vi.mock('@/lib/cleanup/preview-store', () => ({ issueCleanupPreview: async () => ({ previewToken: 't' }) }));
vi.mock('@/lib/notification-service', () => ({ notifyEvent: vi.fn() }));
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));
vi.mock('@/lib/db', () => ({
  prisma: {
    cleanupStrike: { deleteMany: async () => ({ count: 1 }) },
    cleanupHistory: { create: async () => ({}) },
    fileOperationAudit: { create: async () => ({}) },
  },
}));
vi.mock('@/lib/service-helpers', () => ({
  getQBittorrentClient: async () => ({ deleteTorrent: mocks.deleteTorrent, getTorrents: async () => (mocks.deleteTorrent.mock.calls.length + mocks.deleteQueueItem.mock.calls.length > 0 ? [] : [mocks.listed]) }),
  getSonarrClient: async () => ({ deleteQueueItem: mocks.deleteQueueItem, getQueue: async () => ({ records: [], totalRecords: 0 }) }),
}));
// The run's own removal, so the preview is held to what it really does.
vi.mock('@/lib/cleanup/queue-cleaner', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/cleanup/queue-cleaner')>()),
  runQueueCleanerCycle: mocks.runQueueCleanerCycle,
}));

import { executeQueueCleanerRemoval } from '@/lib/cleanup/queue-cleaner';
import { POST } from './route';

const link: LinkedArr = {
  source: 'sonarr', instanceId: 's1', instanceLabel: 's1', contentId: 10, title: 'Show',
  queueItem: { id: 5, downloadId: 'ABC' } as QueueItem,
};

function decision(isPrivate: boolean | null | undefined, options: { deletePrivate: boolean; changeCategory: boolean; deleteUnknownPrivacy?: boolean }, linked: boolean): QueueDecision {
  return {
    torrent: { hash: 'ABC', qbitInstanceId: 'q1', name: 'T', size: 1, progress: 0, ratio: 0, private: isPrivate } as unknown as CleanupTorrent,
    strikeType: 'downloadingMetadata', ruleId: null, ruleName: null, strikeCount: 3, maxStrikes: 3, reason: 'Stuck',
    linked: linked ? link : null, linkedAll: linked ? [link] : [],
    options: { ...options, reSearch: false },
  };
}

async function preview(d: QueueDecision) {
  mocks.runQueueCleanerCycle.mockResolvedValue({ decisions: [d], pendingStrikes: [], warnings: [], binding: {} });
  const body = await (await (POST as unknown as () => Promise<Response>)()).json();
  return body.decisions[0] as { private: boolean | null; action: string; filesShared: boolean };
}

/** What the run did, in the preview's words. */
async function run(d: QueueDecision) {
  mocks.listed = { ...d.torrent, state: 'metaDL' };
  const outcome = await executeQueueCleanerRemoval(d, { triggeredBy: 'manual', actor: { id: 'u1', username: 'owner' } });
  if (outcome.status === 'skipped') return 'skip';
  const [, sent] = (mocks.deleteQueueItem.mock.calls[0] ?? []) as unknown as [number?, { removeFromClient: boolean; changeCategory: boolean }?];
  if (sent?.changeCategory) return 'changeCategory';
  return sent?.removeFromClient || mocks.deleteTorrent.mock.calls.length > 0 ? 'delete' : 'removeFromQueue';
}

beforeEach(() => vi.clearAllMocks());

describe('queue cleaner preview', () => {
  const flags = [false, true];
  const cases = [true, false, null, undefined].flatMap((isPrivate) => flags.flatMap((deletePrivate) => flags.flatMap((changeCategory) => flags.flatMap((linked) => flags.map((deleteUnknownPrivacy) => ({ isPrivate, deletePrivate, changeCategory, linked, deleteUnknownPrivacy }))))));

  it.each(cases)('says what the run does: private $isPrivate, deletePrivate $deletePrivate, changeCategory $changeCategory, linked $linked, deleteUnknownPrivacy $deleteUnknownPrivacy', async ({ isPrivate, deletePrivate, changeCategory, linked, deleteUnknownPrivacy }) => {
    const d = decision(isPrivate, { deletePrivate, changeCategory, deleteUnknownPrivacy }, linked);
    const shown = await preview(d);
    expect(shown.action).toBe(await run(d));
    expect(shown.private).toBe(isPrivate ?? null);
  });

  it.each(cases)('agrees with the run when another torrent uses the files: private $isPrivate, deletePrivate $deletePrivate, changeCategory $changeCategory, linked $linked, deleteUnknownPrivacy $deleteUnknownPrivacy', async ({ isPrivate, deletePrivate, changeCategory, linked, deleteUnknownPrivacy }) => {
    const d = { ...decision(isPrivate, { deletePrivate, changeCategory, deleteUnknownPrivacy }, linked), sharedWith: 'Other' };
    const shown = await preview(d);
    expect(shown.action).toBe(await run(d));
    expect(shown.filesShared).toBe(true);
    // No call may take the files, through qBittorrent or an Arr.
    for (const call of mocks.deleteTorrent.mock.calls as unknown[][]) expect(call[1]).toBe(false);
    for (const call of mocks.deleteQueueItem.mock.calls as unknown[][]) expect(call[1]).toMatchObject({ removeFromClient: false });
  });

  it('shows a magnet stuck without metadata, which no app queued, as skipped', async () => {
    expect(await preview(decision(null, { deletePrivate: false, changeCategory: false }, false))).toMatchObject({ private: null, action: 'skip' });
  });

  it('shows it as deleted once the setting allows it, and still never one known to be private', async () => {
    const options = { deletePrivate: false, changeCategory: false, deleteUnknownPrivacy: true };
    expect(await preview(decision(null, options, false))).toMatchObject({ private: null, action: 'delete' });
    expect(await preview(decision(true, options, false))).toMatchObject({ private: true, action: 'skip' });
  });
});
