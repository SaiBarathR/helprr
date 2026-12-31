import { Prisma, type PrismaClient, type ArchiveJob, type ArchiveJobKind, type ArchivePlatform } from '@prisma/client';

export const LEASE_MS = 60_000;

// The columns hold UTC without a zone, and a database can run in another zone.
const UTC_NOW = Prisma.sql`(NOW() AT TIME ZONE 'UTC')`;

/** One atomic claim: SKIP LOCKED keeps two workers off one job, and an expired lease is taken over. */
export async function claimJob(
  prisma: PrismaClient,
  workerId: string,
  kinds: ArchiveJobKind[],
  platforms: ArchivePlatform[],
  minPriority?: number,
): Promise<ArchiveJob | null> {
  if (platforms.length === 0) return null;
  // Cancelled, then its worker died: nothing is left to acknowledge the cancel, so it ends here.
  await prisma.archiveJob.updateMany({
    where: { platform: { in: platforms }, state: 'RUNNING', cancelRequested: true, leaseUntil: { lt: new Date() } },
    data: { state: 'CANCELLED', stage: 'cancelled', finishedAt: new Date(), leaseOwner: null, leaseUntil: null },
  });

  const rows = await prisma.$queryRaw<ArchiveJob[]>`
    UPDATE "TwitchJob" SET
      "state" = 'RUNNING',
      "leaseOwner" = ${workerId},
      "leaseUntil" = ${UTC_NOW} + (${LEASE_MS} * INTERVAL '1 millisecond'),
      "attempts" = "attempts" + 1,
      "startedAt" = COALESCE("startedAt", ${UTC_NOW}),
      "updatedAt" = ${UTC_NOW}
    WHERE "id" = (
      SELECT "id" FROM "TwitchJob"
      WHERE "platform"::text IN (${Prisma.join(platforms)})
        AND "kind"::text IN (${Prisma.join(kinds)})
        AND "cancelRequested" = false
        ${minPriority === undefined ? Prisma.empty : Prisma.sql`AND "priority" >= ${minPriority}`}
        AND (
          ("state" IN ('QUEUED', 'RETRY_WAIT', 'BLOCKED') AND "runAfter" <= ${UTC_NOW})
          OR ("state" = 'RUNNING' AND "leaseUntil" < ${UTC_NOW})
        )
      ORDER BY "priority" DESC, "runAfter" ASC, "createdAt" ASC
      LIMIT 1
      FOR UPDATE SKIP LOCKED
    )
    RETURNING *
  `;
  return rows[0] ?? null;
}
