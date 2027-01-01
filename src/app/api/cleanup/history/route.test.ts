import { NextRequest } from 'next/server';
import { expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ user: {} as Record<string, unknown>, rows: [] as unknown[], run: vi.fn() }));
vi.mock('@/lib/api-logger', () => ({ withApiLogging: (handler: unknown) => handler }));
vi.mock('@/lib/auth', () => {
  const allow = async () => ({ ok: true, user: mocks.user });
  return { requireUserCapability: allow, requireUserAnyCapability: allow };
});
vi.mock('@/lib/db', () => ({
  prisma: { cleanupHistory: { findMany: async () => mocks.rows, count: async () => mocks.rows.length } },
}));
vi.mock('@/lib/cleanup/preview-store', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  consumeCleanupPreview: async () => ({ binding: 'b', previewId: 'p' }),
}));
vi.mock('@/lib/cleanup/scheduler', () => ({
  runDownloadCleanerExclusive: (run: () => unknown) => run(),
  runQueueCleanerExclusive: (run: () => unknown) => run(),
}));
vi.mock('@/lib/cleanup/download-cleaner', () => ({ runDownloadCleanerCycle: mocks.run }));
vi.mock('@/lib/cleanup/queue-cleaner', () => ({ runQueueCleanerCycle: mocks.run }));

import { GET } from './route';
import { POST as runDownload } from '../download/run/route';
import { POST as runQueue } from '../queue/run/route';

const member = (permissions: Record<string, boolean>) => ({ id: 'u1', username: 'kid', role: 'member', template: 'standard', permissions });
const ERROR = 'connect ECONNREFUSED 10.0.0.5:8080';
const FAILED = { errorMessage: ERROR, targets: [{ target: 'qbittorrent', errorMessage: ERROR }] };
const startRun = () => new NextRequest('http://helprr.test/', { method: 'POST', body: JSON.stringify({ previewToken: 'x'.repeat(40) }) });

const answers: [string, () => Promise<Response>][] = [
  ['the history', () => GET(new NextRequest('http://helprr.test/api/cleanup/history'))],
  ['a download cleaner run', () => runDownload(startRun())],
  ['a queue cleaner run', () => runQueue(startRun())],
];

it.each(answers)('names an app\'s address in %s only for who manages the connections', async (_name, answer) => {
  mocks.rows = [{ id: 'h1', torrentName: 'A', torrentSize: BigInt(5), errorMessage: ERROR, details: { outcome: FAILED } }];
  mocks.run.mockResolvedValue({ decisions: [], outcomes: [FAILED] });

  mocks.user = member({ 'cleanup.view': true, 'cleanup.manage': true });
  const shown = await (await answer()).text();
  expect(shown).toContain('connect ECONNREFUSED');
  expect(shown).not.toContain('10.0.0.5');

  mocks.user = member({ 'cleanup.view': true, 'cleanup.manage': true, 'settings.instances': true });
  expect(await (await answer()).text()).toContain('10.0.0.5');
});
