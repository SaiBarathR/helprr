// A NotificationHistory row is also what stops its event from being sent twice,
// so deleting one within the event's window (an episode that has not aired yet,
// today's digest) sent it again on the next poll. The deleted rows' keys are kept
// here for as long as an event can come round. Without Redis a delete still
// works, and the event may repeat, as it did before.
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { logger } from '@/lib/logger';
import { getRedisClient } from '@/lib/redis';

// The longest window is an upcoming release: up to 7 days' lead plus about 50 h (polling/upcoming.ts).
const KEEP_MS = 10 * 24 * 60 * 60 * 1000;

export interface DeletedNotice {
  dedupeKey: string | null;
  metadata: { grouped?: unknown; itemDedupeKeys?: unknown; recipientUserIds?: unknown };
}

const redisKey = (eventType: string) => `helprr:notifications:deleted:${eventType}`;

/** Deletes history rows and remembers which events they stood for. */
export async function deleteNotices(where: Prisma.NotificationHistoryWhereInput): Promise<number> {
  await remember(where);
  return (await prisma.notificationHistory.deleteMany({ where })).count;
}

async function remember(where: Prisma.NotificationHistoryWhereInput): Promise<void> {
  try {
    const cutoff = Date.now() - KEEP_MS;
    const rows = await prisma.notificationHistory.findMany({
      where: { AND: [where, { createdAt: { gte: new Date(cutoff) } }] },
      select: { eventType: true, dedupeKey: true, metadata: true, createdAt: true },
    });
    const byType = new Map<string, Array<{ score: number; value: string }>>();
    for (const row of rows) {
      const { grouped, itemDedupeKeys, recipientUserIds } = (row.metadata ?? {}) as DeletedNotice['metadata'];
      if (!row.dedupeKey && !Array.isArray(itemDedupeKeys)) continue;
      const notice: DeletedNotice = { dedupeKey: row.dedupeKey, metadata: { grouped, itemDedupeKeys, recipientUserIds } };
      byType.set(row.eventType, [...(byType.get(row.eventType) ?? []), { score: row.createdAt.getTime(), value: JSON.stringify(notice) }]);
    }
    if (byType.size === 0) return;
    const redis = await getRedisClient();
    for (const [eventType, members] of byType) {
      const key = redisKey(eventType);
      await redis.zRemRangeByScore(key, '-inf', cutoff);
      await redis.zAdd(key, members);
      await redis.expire(key, KEEP_MS / 1000);
    }
  } catch (error) {
    logger.warn('Could not remember deleted notifications', { reason: error instanceof Error ? error.message : String(error) }, { scope: 'notifications' });
  }
}

/** The deleted rows of one event type whose event could still come round. */
export async function deletedNotices(eventType: string): Promise<DeletedNotice[]> {
  try {
    const values = await (await getRedisClient()).zRangeByScore(redisKey(eventType), Date.now() - KEEP_MS, '+inf');
    return values.map((value) => JSON.parse(value) as DeletedNotice);
  } catch {
    return [];
  }
}

export async function wasDeleted(eventType: string, dedupeKey: string): Promise<boolean> {
  return (await deletedNotices(eventType)).some((notice) => notice.dedupeKey === dedupeKey
    || (Array.isArray(notice.metadata.itemDedupeKeys) && notice.metadata.itemDedupeKeys.includes(dedupeKey)));
}
