import { NextRequest, NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';
import { endOfDay } from 'date-fns';
import { prisma } from '@/lib/db';
import { requireUserCapability } from '@/lib/auth';
import { isKnownEventType } from '@/lib/notification-events';
import { withApiLogging } from '@/lib/api-logger';
import { upstreamErrorResponse } from '@/lib/api-error';
import { parsePageParams } from '@/lib/pagination';
import { historyScope } from '@/lib/notification-scope';
import { deleteNotices } from '@/lib/deleted-notices';

// Covers the tallest dashboard Notifications widget (100 grid rows asks for
// about 165); the history page asks for 30.
const NOTIFICATIONS_MAX_PAGE_SIZE = 200;

function buildWhere(searchParams: URLSearchParams): Prisma.NotificationHistoryWhereInput {
  const where: Prisma.NotificationHistoryWhereInput = {};

  const read = searchParams.get('read');
  const unreadOnly = searchParams.get('unreadOnly') === 'true';
  if (read === 'true') where.read = true;
  else if (read === 'false') where.read = false;
  else if (unreadOnly) where.read = false;

  const q = searchParams.get('q')?.trim();
  if (q) {
    where.OR = [
      { title: { contains: q, mode: 'insensitive' } },
      { body: { contains: q, mode: 'insensitive' } },
    ];
  }

  const eventTypeParam = searchParams.get('eventType');
  if (eventTypeParam) {
    const types = eventTypeParam
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0 && isKnownEventType(s));
    if (types.length > 0) where.eventType = { in: types };
  }

  const dateFrom = searchParams.get('dateFrom');
  const dateTo = searchParams.get('dateTo');
  if (dateFrom || dateTo) {
    const range: Prisma.DateTimeFilter = {};
    if (dateFrom) {
      const from = new Date(dateFrom);
      if (!Number.isNaN(from.getTime())) range.gte = from;
    }
    if (dateTo) {
      const to = new Date(dateTo);
      // A bare date means that whole day; the app sends the exact end of its own day.
      if (!Number.isNaN(to.getTime())) range.lte = dateTo.includes('T') ? to : endOfDay(to);
    }
    if (range.gte || range.lte) where.createdAt = range;
  }

  return where;
}

async function getHandler(request: NextRequest) {
  const auth = await requireUserCapability('notifications.view');
  if (!auth.ok) return auth.response;

  try {
    const { searchParams } = request.nextUrl;
    const { page, pageSize, skip, take } = parsePageParams(searchParams, { defaultSize: 50, maxSize: NOTIFICATIONS_MAX_PAGE_SIZE });

    // Members see only their own owned events; admins see everything (incl. the
    // null-owner instance/global events), but only their own copy of a follower alert.
    const where = { ...buildWhere(searchParams), AND: [historyScope(auth.user)] };

    const [records, totalRecords] = await Promise.all([
      prisma.notificationHistory.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take,
      }),
      prisma.notificationHistory.count({ where }),
    ]);

    return NextResponse.json({ page, pageSize, totalRecords, records });
  } catch (error) {
    return upstreamErrorResponse(error, 'Failed');
  }
}

async function deleteHandler(request: NextRequest) {
  const auth = await requireUserCapability('notifications.view');
  if (!auth.ok) return auth.response;

  try {
    const { searchParams } = request.nextUrl;
    const where = buildWhere(searchParams);
    const all = searchParams.get('all') === 'true';
    // Members can only ever clear their own history.
    const scoped = auth.user.role !== 'admin';

    if (Object.keys(where).length === 0 && !all && !scoped) {
      return NextResponse.json(
        { error: 'Refusing unfiltered delete; pass ?all=true to confirm' },
        { status: 400 },
      );
    }

    const count = await deleteNotices({ ...where, AND: [historyScope(auth.user)] });
    return NextResponse.json({ deletedCount: count });
  } catch (error) {
    return upstreamErrorResponse(error, 'Failed');
  }
}

export const GET = withApiLogging(getHandler, 'api/notifications');
export const DELETE = withApiLogging(deleteHandler, 'api/notifications');
