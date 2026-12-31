import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  user: { id: 'u1', username: 'member', role: 'member', capabilities: {} as Record<string, boolean> },
  deleteMany: vi.fn(),
  findUnique: vi.fn(),
  send: vi.fn(),
}));
vi.mock('@/lib/auth', () => ({ requireUserAllCapabilities: async () => ({ ok: true, user: mocks.user }) }));
vi.mock('@/lib/permissions', () => ({ can: (user: typeof mocks.user, cap: string) => user.capabilities[cap] === true }));
vi.mock('@/lib/api-logger', () => ({ withApiLogging: (handler: unknown) => handler }));
vi.mock('@/lib/db', () => ({ prisma: { manualDownload: { deleteMany: mocks.deleteMany, findUnique: mocks.findUnique } } }));
vi.mock('@/lib/manual-downloads/send', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/manual-downloads/send')>()),
  sendManualDownload: mocks.send,
}));

import { DELETE } from '../[id]/route';
import { POST as cancel } from '../[id]/cancel/route';
import { POST as importFiles } from '../[id]/import/route';
import { POST as rescan } from '../[id]/rescan/route';
import { POST as checkFallback } from '../fallback/check/route';
import { POST as startFallback } from '../fallback/route';
import { POST as preflight } from '../preflight/route';
import { POST } from '../route';

const MAGNET = 'magnet:?xt=urn:btih:382cc016ff22946008ecddcb0dda820f42b0cd5a&dn=Night.of.the.Living.Dead.1968.1080p.BluRay.x264-GRP';
function sendRequest(extra: Record<string, unknown>) {
  const form = new FormData();
  form.append('request', JSON.stringify({ service: 'RADARR', instanceId: 'i1', externalId: 10331, magnetUrl: MAGNET, clientRequestId: 'req-00001', ...extra }));
  return new Request('http://localhost/api/manual-downloads', { method: 'POST', body: form });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.user.capabilities = { 'movies.add': true, 'movies.view': true };
});

describe('manual download route guards', () => {
  it('will not unlink a download that is still being sent', async () => {
    mocks.deleteMany.mockResolvedValue({ count: 0 });
    mocks.findUnique.mockResolvedValue({ id: 'md1', service: 'RADARR' });
    const res = await DELETE(new Request('http://localhost/api/manual-downloads/md1', { method: 'DELETE' }), { params: Promise.resolve({ id: 'md1' }) });
    expect(res.status).toBe(409);
    expect(mocks.deleteMany).toHaveBeenCalledWith({ where: { id: 'md1', status: { notIn: ['PREFLIGHT', 'CREATING_MEDIA', 'SUBMITTING_RELEASE'] } } });
  });

  it('treats a download for a library the user may not see as not there', async () => {
    mocks.user.capabilities = { 'movies.add': true };
    mocks.findUnique.mockResolvedValue({ id: 'md1', service: 'RADARR', mode: 'QBIT_REVIEWED', status: 'BLOCKED', instanceId: 'i1', arrItemId: 1, files: [] });
    const params = { params: Promise.resolve({ id: 'md1' }) };
    const url = 'http://localhost/api/manual-downloads/md1';
    const post = (body: unknown) => new Request(url, { method: 'POST', body: JSON.stringify(body) });
    const answers = await Promise.all([
      DELETE(new Request(url, { method: 'DELETE' }), params),
      cancel(post({}), params),
      rescan(post({}), params),
      importFiles(post({ files: [{ fileId: 'f1', decision: 'IGNORE' }] }), params),
    ]);
    expect(answers.map((res) => res.status)).toEqual([404, 404, 404, 404]);
    expect(mocks.deleteMany).not.toHaveBeenCalled();
  });

  it('sends only to a library the user may see, since the download could not be followed otherwise', async () => {
    mocks.user.capabilities = { 'movies.add': true };
    const json = () => new Request('http://localhost/x', {
      method: 'POST',
      body: JSON.stringify({ service: 'RADARR', instanceId: 'i1', externalId: 10331, infoHash: '382cc016ff22946008ecddcb0dda820f42b0cd5a', clientRequestId: 'req-00001', selectedFileIndexes: [0] }),
    });
    const answers = await Promise.all([POST(sendRequest({})), preflight(sendRequest({})), checkFallback(json()), startFallback(json())]);
    expect(answers.map((res) => res.status)).toEqual([403, 403, 403, 403]);
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('needs the monitoring capability to monitor an existing title', async () => {
    const refused = await POST(sendRequest({ monitorTarget: true }));
    expect(refused.status).toBe(403);
    expect(mocks.send).not.toHaveBeenCalled();

    mocks.user.capabilities = { 'movies.add': true, 'movies.view': true, 'movies.editMonitoring': true };
    mocks.send.mockResolvedValue({ id: 'md1', mode: 'ARR_MANAGED', status: 'QUEUED', service: 'RADARR', createdAt: new Date(), updatedAt: new Date(), completedAt: null, events: [] });
    expect((await POST(sendRequest({ monitorTarget: true }))).status).toBe(201);
  });
});
