import { prisma } from '@/lib/db';
import { logger } from '@/lib/logger';
import { notifyEvent } from '@/lib/notification-service';
import type { SeerrClient } from '@/lib/seerr-client';
import { withVersion } from '@/lib/seerr-helpers';
import { SEERR_MEDIA_STATUS, SEERR_REQUEST_STATUS, type SeerrMediaStatus, type SeerrRequestStatus } from '@/types/seerr';

// Requests waiting in Helprr for a title that Seerr has approved.

export interface ApprovedTitle {
  mediaType: 'movie' | 'tv';
  tmdbId: number;
  is4k: boolean;
  /** Series only: the approved seasons. */
  seasons: number[];
  /** Series only: that is every season there is. */
  allSeasons: boolean;
}

interface WaitingRequest {
  userId: string | null;
  title: string | null;
  mediaType: string;
  is4k: boolean;
  user: { displayName: string } | null;
}

/** Tells the member who made a request that it was approved. */
export async function notifyRequestApproved(row: WaitingRequest): Promise<void> {
  if (!row.userId || !row.user) return;
  await notifyEvent({
    eventType: 'requestApproved',
    title: 'Request approved',
    // Admins read it too, among everyone's notices.
    body: `${row.user.displayName}'s request for ${withVersion(row.title ?? (row.mediaType === 'tv' ? 'a series' : 'a movie'), row.is4k)} was approved`,
    url: '/requests',
    userIds: [row.userId],
    ownerUserId: row.userId,
  }).catch(() => {});
}

/**
 * Settles the other requests waiting for an approved title, and tells those members theirs was
 * approved too: Seerr takes a title once, so they could only be declined. A series request with a
 * season that was not approved stays. Never throws: the approval itself stands.
 */
export async function settleWaitingRequests(approved: ApprovedTitle, toldUserId: string | null = null): Promise<void> {
  try {
    const { mediaType, tmdbId, is4k } = approved;
    const waiting = await prisma.pendingRequest.findMany({
      where: { mediaType, tmdbId, is4k },
      include: { user: { select: { displayName: true } } },
    });
    const told = new Set([toldUserId]);
    for (const row of waiting) {
      // No seasons stored: all of them.
      const covered = mediaType === 'movie' || (Array.isArray(row.seasons)
        ? (row.seasons as number[]).every((season) => approved.seasons.includes(season))
        : approved.allSeasons);
      if (!covered) continue;
      // Skips a row that an approval or a decline holds: that one answers the member.
      const settled = await prisma.$executeRaw`
        DELETE FROM "PendingRequest" WHERE "id" IN (
          SELECT "id" FROM "PendingRequest" WHERE "id" = ${row.id} FOR UPDATE SKIP LOCKED
        )`;
      // One person can have asked twice for a series, for other seasons each time.
      if (settled === 0 || told.has(row.userId)) continue;
      told.add(row.userId);
      await notifyRequestApproved(row);
    }
  } catch (error) {
    logger.warn('Other requests for an approved title could not be settled', { error, tmdbId: approved.tmdbId }, { scope: 'seerr' });
  }
}

/**
 * What Seerr already has approved or available of a title it does not take (again), when that is
 * everything asked for; else null. A request that still waits in Seerr, or failed there, is no approval.
 */
export async function approvedInSeerr(
  client: SeerrClient,
  asked: { mediaType: 'movie' | 'tv'; tmdbId: number; is4k: boolean; seasons?: number[] | 'all' }
): Promise<ApprovedTitle | null> {
  const { mediaType, tmdbId, is4k } = asked;
  const { mediaInfo, seasons: known = [] } = await client.getRequestState(mediaType, tmdbId);
  if (!mediaInfo) return null;
  const requests = (mediaInfo.requests ?? []).filter((request) => request.is4k === is4k);
  const statusOf = (of: { status?: SeerrMediaStatus; status4k?: SeerrMediaStatus } | undefined) => (is4k ? of?.status4k : of?.status);
  const has = (status: SeerrMediaStatus | undefined, requestStatuses: SeerrRequestStatus[]) =>
    requestStatuses.includes(SEERR_REQUEST_STATUS.APPROVED)
    || status === SEERR_MEDIA_STATUS.AVAILABLE
    // Under way without a request: it was added in the app itself. A failed request leaves "processing" behind.
    || ((status === SEERR_MEDIA_STATUS.PROCESSING || status === SEERR_MEDIA_STATUS.PARTIALLY_AVAILABLE)
      && !requestStatuses.some((s) => s === SEERR_REQUEST_STATUS.PENDING_APPROVAL || s === SEERR_REQUEST_STATUS.FAILED));

  const title = { mediaType, tmdbId, is4k };
  if (mediaType === 'movie') {
    return has(statusOf(mediaInfo), requests.map((request) => request.status)) ? { ...title, seasons: [], allSeasons: false } : null;
  }
  const hasSeason = (season: number) => has(
    statusOf(mediaInfo.seasons?.find((s) => s.seasonNumber === season)),
    requests.filter((request) => request.seasons?.some((s) => s.seasonNumber === season)).map((request) => request.status),
  );
  // As Seerr reads "all": without the specials and the seasons that have no episodes yet.
  const every = known.filter((s) => s.seasonNumber > 0 && s.episodeCount > 0).map((s) => s.seasonNumber);
  const wanted = Array.isArray(asked.seasons) && asked.seasons.length > 0 ? asked.seasons : every;
  if (wanted.length === 0 || !wanted.every(hasSeason)) return null;
  return { ...title, seasons: [...new Set([...wanted, ...every.filter(hasSeason)])], allSeasons: every.length > 0 && every.every(hasSeason) };
}
