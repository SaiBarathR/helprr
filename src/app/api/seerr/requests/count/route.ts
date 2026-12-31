import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { getSeerrClient } from '@/lib/service-helpers';
import { requireUserCapability } from '@/lib/auth';
import { withApiLogging } from '@/lib/api-logger';
import { logger } from '@/lib/logger';

async function getHandler(): Promise<NextResponse> {
  // Aggregate request counts are an admin/approver dashboard metric.
  const auth = await requireUserCapability('requests.approve');
  if (!auth.ok) return auth.response;

  try {
    const client = await getSeerrClient();
    // Members' requests wait in Helprr; Seerr knows of them only once approved.
    const [counts, waitingHere] = await Promise.all([client.getRequestCount(), prisma.pendingRequest.count()]);
    return NextResponse.json({ ...counts, pending: counts.pending + waitingHere });
  } catch (error) {
    logger.error(
      'Seerr request count failed',
      error instanceof Error
        ? { message: error.message, stack: error.stack }
        : { error },
      { scope: 'api/seerr/requests/count' }
    );
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

export const GET = withApiLogging(getHandler, 'api/seerr/requests/count');
