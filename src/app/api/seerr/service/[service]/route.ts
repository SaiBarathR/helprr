import { NextRequest, NextResponse } from 'next/server';
import { getSeerrClient } from '@/lib/service-helpers';
import { requireUser } from '@/lib/auth';
import { can } from '@/lib/permissions';
import { withApiLogging } from '@/lib/api-logger';
import { upstreamErrorResponse } from '@/lib/api-error';

// Quality profiles / root folders / tags for the request + approve modals.
async function getHandler(
  request: NextRequest,
  { params }: { params: Promise<{ service: string }> }
): Promise<NextResponse> {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  // The request sheet and the approve sheet.
  const isApprover = can(auth.user, 'requests.approve');
  if (!isApprover && !can(auth.user, 'requests.create')) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  const { service } = await params;
  if (service !== 'radarr' && service !== 'sonarr') {
    return NextResponse.json({ error: 'Invalid service' }, { status: 400 });
  }
  const is4k = request.nextUrl.searchParams.get('is4k') === 'true';
  // The server a waiting request was made for. Only approvers open those; others
  // see the default server's options, as in the request sheet.
  const wanted = request.nextUrl.searchParams.get('serverId');
  const serverId = wanted && /^\d+$/.test(wanted) && isApprover ? Number(wanted) : undefined;

  try {
    const client = await getSeerrClient();
    const data = await client.getServiceData(service, { is4k, serverId });
    return NextResponse.json(data);
  } catch (error) {
    return upstreamErrorResponse(error, 'Failed to load service options');
  }
}

export const GET = withApiLogging(getHandler, 'api/seerr/service/[service]');
