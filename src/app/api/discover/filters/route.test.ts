import { beforeEach, expect, it, vi } from 'vitest';
import { ConfigurationError } from '@/lib/config-error';

const getTMDBClient = vi.hoisted(() => vi.fn());
vi.mock('@/lib/auth', () => ({ requireAuth: async () => null, requireUserCapability: async () => ({ ok: true, user: {} }), requireUserAnyCapability: async () => ({ ok: true, user: {} }) }));
vi.mock('@/lib/api-logger', () => ({ withApiLogging: (handler: unknown) => handler }));
vi.mock('@/lib/service-helpers', () => ({ getTMDBClient }));
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));

import { NextRequest } from 'next/server';
import { GET as filters } from './route';
import { GET as regions } from '@/app/api/settings/watch-provider-regions/route';

const routes = [['the Discover filters', filters], ['the region list', regions]] as const;
const get = (route: unknown) => (route as (request: NextRequest) => Promise<Response>)(new NextRequest('http://localhost/x'));
beforeEach(() => vi.spyOn(console, 'error').mockImplementation(() => {}));

it.each(routes)('%s says TMDB is not set up', async (_name, route) => {
  getTMDBClient.mockRejectedValue(new ConfigurationError('TMDB is not configured. Please add a TMDB connection in Settings.'));
  const res = await get(route);
  expect(res.status).toBe(409);
  expect((await res.json()).error).toContain('TMDB is not configured');
});

it.each(routes)('%s still answers 500 when TMDB itself fails', async (_name, route) => {
  getTMDBClient.mockRejectedValue(new Error('boom'));
  expect((await get(route)).status).toBe(500);
});
