import { beforeEach, expect, it, vi } from 'vitest';

vi.mock('@/lib/db', () => ({ prisma: { serviceConnection: { findFirst: vi.fn(async () => null), findUnique: vi.fn(async () => null) } } }));

import { upstreamErrorResponse } from '@/lib/api-error';
import { ConfigurationError } from '@/lib/config-error';
import { resolveConnection } from '@/lib/arr-instances';
import { getTMDBClient } from '@/lib/service-helpers';

beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });

it('answers 409 with the reason when TMDB is not connected', async () => {
  const error = await getTMDBClient().catch((e: unknown) => e);
  const response = upstreamErrorResponse(error, 'Failed to load');
  expect(response.status).toBe(409);
  expect((await response.json()).error).toContain('TMDB is not configured');
});

// The page then says the title was not found, not that the app is down with a Retry that never helps.
it('answers 404 for an instance that was removed, without its id', async () => {
  const error = await resolveConnection('RADARR', 'removed-id').catch((e: unknown) => e);
  const response = upstreamErrorResponse(error, 'Failed to load');
  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({ error: 'This instance is no longer connected' });
});

it('leaves the other apps and real failures at 500', () => {
  expect(upstreamErrorResponse(new ConfigurationError('Seerr is not configured.'), 'Failed').status).toBe(500);
  expect(upstreamErrorResponse(new Error('boom'), 'Failed').status).toBe(500);
});
