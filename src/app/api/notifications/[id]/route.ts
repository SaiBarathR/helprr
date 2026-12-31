import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { requireUserCapability } from '@/lib/auth';
import { historyScope } from '@/lib/notification-scope';
import { deleteNotices } from '@/lib/deleted-notices';
import { withApiLogging } from '@/lib/api-logger';
import { upstreamErrorResponse } from '@/lib/api-error';

async function putHandler(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireUserCapability('notifications.view');
  if (!auth.ok) return auth.response;

  try {
    const { id } = await params;
    // Members may only touch their own notifications.
    const owned = await prisma.notificationHistory.findFirst({
      where: { id, ...historyScope(auth.user) },
      select: { id: true },
    });
    if (!owned) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    const notification = await prisma.notificationHistory.update({
      where: { id },
      data: { read: true },
    });
    return NextResponse.json(notification);
  } catch (error) {
    return upstreamErrorResponse(error, 'Failed');
  }
}

async function deleteHandler(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireUserCapability('notifications.view');
  if (!auth.ok) return auth.response;

  try {
    const { id } = await params;
    const count = await deleteNotices({ id, ...historyScope(auth.user) });
    if (count === 0) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    return NextResponse.json({ success: true });
  } catch (error) {
    return upstreamErrorResponse(error, 'Failed');
  }
}

export const PUT = withApiLogging(putHandler, 'api/notifications/[id]');
export const DELETE = withApiLogging(deleteHandler, 'api/notifications/[id]');
