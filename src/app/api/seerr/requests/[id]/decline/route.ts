import { NextRequest, NextResponse } from 'next/server';
import { getSeerrClient } from '@/lib/service-helpers';
import { requireUserCapability } from '@/lib/auth';
import { withApiLogging } from '@/lib/api-logger';
import { upstreamErrorResponse } from '@/lib/api-error';
import { seerrRequestFor } from '@/lib/seerr-own-request';

async function postHandler(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const auth = await requireUserCapability('requests.approve');
  if (!auth.ok) return auth.response;

  try {
    const { id: raw } = await params;
    if (!/^\d+$/.test(raw)) {
      return NextResponse.json({ error: 'Invalid request id' }, { status: 400 });
    }
    const id = Number.parseInt(raw, 10);
    if (!Number.isFinite(id) || id <= 0) {
      return NextResponse.json({ error: 'Invalid request id' }, { status: 400 });
    }
    const client = await getSeerrClient();
    const data = await client.declineRequest(id);
    return NextResponse.json(seerrRequestFor(auth.user, data));
  } catch (error) {
    return upstreamErrorResponse(error, 'Failed to decline request');
  }
}

export const POST = withApiLogging(postHandler, 'api/seerr/requests/[id]/decline');
