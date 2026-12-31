import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** A device's event choices: admin-only events are neither listed to nor accepted from a member. */

const mocks = vi.hoisted(() => ({
  user: {} as { id: string; role: string },
  rows: [] as Array<{ eventType: string; enabled: boolean }>,
  upsert: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({ requireUserCapability: async () => ({ ok: true, user: mocks.user }) }));
vi.mock('@/lib/api-logger', () => ({ withApiLogging: (handler: unknown) => handler }));
vi.mock('@/lib/db', () => ({
  prisma: {
    pushSubscription: { findFirst: async () => ({ id: 'sub-1' }) },
    notificationPreference: {
      createMany: async () => ({ count: 0 }),
      findMany: async ({ where }: { where: { eventType?: { notIn: string[] } } }) => (
        mocks.rows.filter((row) => !where.eventType?.notIn.includes(row.eventType))
      ),
      upsert: mocks.upsert,
    },
  },
}));

import { GET, POST } from '@/app/api/notifications/preferences/route';

const list = async () => {
  const res = await GET(new NextRequest('http://localhost/api/notifications/preferences?subscriptionId=sub-1'));
  return ((await res.json()) as Array<{ eventType: string }>).map((row) => row.eventType);
};
const save = (eventType: string) => POST(new NextRequest('http://localhost/api/notifications/preferences', {
  method: 'POST', body: JSON.stringify({ subscriptionId: 'sub-1', eventType, enabled: true }),
}));

beforeEach(() => {
  mocks.upsert.mockReset().mockImplementation(async ({ create }) => create);
  // Turned on before the event became admin-only.
  mocks.rows = ['imported', 'jellyfinPlaybackStart', 'securityAlert'].map((eventType) => ({ eventType, enabled: true }));
});

describe('notification preferences', () => {
  it('leaves admin-only events out of a member\'s list and refuses to save them', async () => {
    mocks.user = { id: 'member-1', role: 'member' };
    expect(await list()).toEqual(['imported']);

    expect((await save('jellyfinPlaybackStart')).status).toBe(403);
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect((await save('imported')).status).toBe(200);
  });

  it('lists and saves them for an admin', async () => {
    mocks.user = { id: 'admin-1', role: 'admin' };
    expect(await list()).toEqual(['imported', 'jellyfinPlaybackStart', 'securityAlert']);
    expect((await save('jellyfinPlaybackStart')).status).toBe(200);
  });
});
