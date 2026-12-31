import { NextRequest } from 'next/server';
import { requireUserAllCapabilities } from '@/lib/auth';
import { withApiLogging } from '@/lib/api-logger';
import { arrHealthResponse } from '@/lib/server/arr-health-route';

// One instance's health checks. Gated like the health push (notify.health,
// admins always): the messages name hosts, paths and download clients.
async function getHandler(request: NextRequest) {
  const auth = await requireUserAllCapabilities(['notify.health', 'movies.view']);
  if (!auth.ok) return auth.response;
  return arrHealthResponse('RADARR', request);
}

export const GET = withApiLogging(getHandler, 'api/radarr/health');
