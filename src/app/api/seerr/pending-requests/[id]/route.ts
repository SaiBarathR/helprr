import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { requireUser } from '@/lib/auth';
import { can } from '@/lib/permissions';
import { notifyEvent } from '@/lib/notification-service';
import { withVersion } from '@/lib/seerr-helpers';
import { withApiLogging } from '@/lib/api-logger';

// Cancel (member, own) / decline (admin, any) a Helprr-pending request.
async function deleteHandler(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const { id } = await params;
  const row = await prisma.pendingRequest.findUnique({
    where: { id },
    select: { id: true, userId: true, title: true, mediaType: true, is4k: true, user: { select: { displayName: true } } },
  });
  if (!row) return NextResponse.json({ error: 'Not found' }, { status: 404 });

  const isApprover = can(auth.user, 'requests.approve');
  const isOwner = row.userId === auth.user.id;
  if (!isApprover && !isOwner) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  // Skips the row while an approval holds it, so the member never hears both answers.
  const count = await prisma.$executeRaw`
    DELETE FROM "PendingRequest" WHERE "id" IN (
      SELECT "id" FROM "PendingRequest" WHERE "id" = ${id} FOR UPDATE SKIP LOCKED
    )`;
  if (count === 0) {
    return NextResponse.json({ error: 'This request is being handled right now. Reload to see it.' }, { status: 409 });
  }

  // An admin declining someone else's request tells the requester.
  if (isApprover && !isOwner && row.userId && row.user) {
    await notifyEvent({
      eventType: 'requestDeclined',
      title: 'Request declined',
      // Admins read it too, among everyone's notices.
      body: `${row.user.displayName}'s request for ${withVersion(row.title ?? (row.mediaType === 'tv' ? 'a series' : 'a movie'), row.is4k)} was declined`,
      url: '/requests',
      userIds: [row.userId],
      ownerUserId: row.userId,
    }).catch(() => {});
  }

  return NextResponse.json({ ok: true });
}

export const DELETE = withApiLogging(deleteHandler, 'api/seerr/pending-requests/[id]');
