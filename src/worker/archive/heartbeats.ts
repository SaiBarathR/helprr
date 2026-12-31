import type { PrismaClient } from '@prisma/client';

const KEEP_MS = 30 * 24 * 60 * 60_000;

/** Every start adds a row. The newest stays whatever its age: the status page reads it to say when a worker was last seen. */
export async function forgetOldHeartbeats(prisma: PrismaClient): Promise<number> {
  const newest = await prisma.archiveWorkerHeartbeat.findFirst({ orderBy: { lastSeenAt: 'desc' }, select: { id: true } });
  if (!newest) return 0;
  const { count } = await prisma.archiveWorkerHeartbeat.deleteMany({
    where: { id: { not: newest.id }, lastSeenAt: { lt: new Date(Date.now() - KEEP_MS) } },
  });
  return count;
}
