import { Prisma, type PrismaClient, type ArchiveJob, type ArchiveJobKind, type ArchivePlatform } from '@prisma/client';
import { MAX_ATTEMPTS } from '@/lib/archive/job-errors';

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
  await failWornOutJobs(prisma, platforms);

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

// A job that takes its worker down never reports a failure, so without this it would be taken over
// for ever. A normal stop gives its attempt back, so only a worker that died uses one up.
async function failWornOutJobs(prisma: PrismaClient, platforms: ArchivePlatform[]): Promise<void> {
  const wornOut: Prisma.ArchiveJobWhereInput = {
    platform: { in: platforms }, state: 'RUNNING', cancelRequested: false, leaseUntil: { lt: new Date() }, attempts: { gte: MAX_ATTEMPTS },
    // Died between the two renames of a swap: only taking it over puts the file back.
    OR: [{ kind: { not: 'REENCODE' } }, { stage: null }, { stage: { not: 'swapping' } }],
  };
  // A format lookup leaves no history, as when it fails by itself.
  await prisma.archiveJob.deleteMany({ where: { ...wornOut, kind: 'FORMATS' } });
  const lastError = `The worker stopped before it could finish attempt ${MAX_ATTEMPTS} of ${MAX_ATTEMPTS}, so Helprr gave up.`;
  const failed = await prisma.archiveJob.updateManyAndReturn({
    where: wornOut,
    data: { state: 'FAILED', errorClass: 'workerStopped', lastError, finishedAt: new Date(), leaseOwner: null, leaseUntil: null },
    select: { id: true },
  });
  if (failed.length > 0) {
    await prisma.archiveJobEvent.createMany({ data: failed.map(({ id }) => ({ jobId: id, level: 'error', message: lastError })) });
  }
}
