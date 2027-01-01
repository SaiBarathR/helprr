// Seerr: new requests and their approval, decline, failure and availability; the requests badge.
import { prisma } from '@/lib/db';
import { getSeerrClient } from '@/lib/service-helpers';
import { ConfigurationError } from '@/lib/config-error';
import { getDefaultConnection } from '@/lib/arr-instances';
import { SEERR_MEDIA_STATUS, SEERR_REQUEST_STATUS, requestedMediaStatus } from '@/types/seerr';
import { getCachedSeerrMediaDetail, formatSeerrMediaLabel } from '@/lib/seerr-helpers';
import { logger } from '@/lib/logger';
import { noteJobFailure } from '@/lib/polling-job-report';
import { writeBadgeSlice } from '@/lib/cache/badge-counts';
import { wasApprovedHere } from '@/lib/cache/seerr-approved-here';
import { notifyAndLog } from './shared';

// The newest requests each poll reads.
const REQUEST_WINDOW = 50;
// How many older requests are remembered as already available.
const OLDER_AVAILABLE_CAP = 500;

export async function pollSeerr() {
  let client;
  try {
    client = await getSeerrClient();
  } catch (error) {
    if (!(error instanceof ConfigurationError)) noteJobFailure(error);
    logger.debug('Skipping Seerr poll because client is unavailable', { error }, { scope: 'polling' });
    return;
  }

  const connection = await getDefaultConnection('SEERR');
  if (!connection) return;

  const state = await prisma.pollingState.upsert({
    where: { serviceConnectionId: connection.id },
    update: {},
    create: { serviceConnectionId: connection.id },
  });

  let listing;
  try {
    listing = await client.listRequests({ take: REQUEST_WINDOW, skip: 0, sort: 'added', sortDirection: 'desc' });
  } catch (error) {
    noteJobFailure(error);
    logger.warn('Seerr request poll failed', error, { scope: 'polling' });
    return;
  }

  const requests = listing.results;

  // `availableSeen` stays true once a request's media has been AVAILABLE, so a
  // later dip and return (Seerr's daily Sonarr Scan marks a show with an
  // announced, unaired season as not fully available until its next Jellyfin
  // sync) does not announce the same request again.
  // `outsideWindow` marks one kept only for that, after newer requests pushed it
  // out of the window: if it comes back, it is not announced again either.
  // `is4k` marks a 4K request. One without it was saved with the normal version's
  // status, which says nothing about the 4K one: it starts from today's status.
  type Snapshot = { id: number; reqStatus: number; mediaStatus: number; is4k?: true; availableSeen?: true; outsideWindow?: true };
  const savedSnapshots: Snapshot[] = Array.isArray(state.lastQueueIds)
    ? (state.lastQueueIds as unknown as Snapshot[]).filter(
        (s) =>
          s &&
          typeof s === 'object' &&
          typeof (s as Snapshot).id === 'number' &&
          typeof (s as Snapshot).reqStatus === 'number' &&
          typeof (s as Snapshot).mediaStatus === 'number'
      )
    : [];
  const requests4k = new Map(requests.filter((r) => r.is4k).map((r) => [r.id, r]));
  const prevSnapshots = savedSnapshots.map((s): Snapshot => {
    const request = s.is4k ? undefined : requests4k.get(s.id);
    return request ? { id: s.id, reqStatus: s.reqStatus, mediaStatus: requestedMediaStatus(request), is4k: true } : s;
  });
  const prevMap = new Map(prevSnapshots.filter((s) => !s.outsideWindow).map((s) => [s.id, s]));
  // Null until the first poll is saved: an empty list means Seerr had no requests then.
  const firstRun = state.lastQueueIds === null;
  // High-water mark: Seerr request IDs are auto-increment, so anything not
  // in prevMap whose id is <= lastMaxId is an old request that slid into our
  // top-50 window because a newer one was deleted — not a creation.
  const lastMaxId = prevSnapshots.reduce((m, s) => (s.id > m ? s.id : m), 0);
  // Snapshots written before `availableSeen` existed count as seen when they
  // were already AVAILABLE.
  const wasAvailable = (s: Snapshot | undefined) =>
    !!s && (s.availableSeen === true || s.mediaStatus === SEERR_MEDIA_STATUS.AVAILABLE);
  // Every id below the last window's means Seerr was reinstalled and counts from
  // 1 again: these are other requests than the ones remembered.
  const idsRestarted = Math.max(...requests.map((r) => r.id)) < Math.min(...prevMap.keys());
  const seenAvailable = idsRestarted ? [] : prevSnapshots.filter(wasAvailable);
  const availableBefore = new Set(seenAvailable.map((s) => s.id));

  logger.debug('Seerr requests polled', {
    requestCount: requests.length,
    previousCount: prevSnapshots.length,
    firstRun,
  }, { scope: 'polling' });

  // Request-status notifications go to the requesting member plus every admin
  // (approvers stay in the loop). Resolve the admin list once per cycle.
  const adminIds = (
    await prisma.user.findMany({
      where: { role: 'admin', status: 'active' },
      select: { id: true },
    })
  ).map((u) => u.id);

  // Resolve the Helprr owner for every requester in this window in a single
  // query (batched instead of one findFirst per notifying request), keyed by
  // the Seerr user id so the loop is a Map lookup.
  const seerrIds = Array.from(
    new Set(
      requests
        .map((req) => req.requestedBy?.id)
        .filter((id): id is number => id != null)
        .map((id) => String(id))
    )
  );
  const ownerBySeerrId = new Map(
    seerrIds.length
      ? (
          await prisma.user.findMany({
            where: { seerrUserId: { in: seerrIds } },
            select: { id: true, seerrUserId: true },
          })
        ).map((u) => [u.seerrUserId as string, u.id])
      : []
  );

  for (const req of requests) {
    const reqStatus = Number(req.status);
    const mediaStatus = requestedMediaStatus(req);
    const isNew = !prevMap.has(req.id) && !firstRun && req.id > lastMaxId;
    // Approved in Helprr: known since then, so only what happened to it afterwards is news.
    const prev = prevMap.get(req.id) ?? (isNew && (await wasApprovedHere(req.id))
      ? { id: req.id, reqStatus: SEERR_REQUEST_STATUS.APPROVED, mediaStatus: SEERR_MEDIA_STATUS.PENDING }
      : undefined);
    const requesterLabel =
      req.requestedBy?.displayName ??
      req.requestedBy?.username ??
      req.requestedBy?.plexUsername ??
      req.requestedBy?.jellyfinUsername ??
      `User ${req.requestedBy?.id ?? '?'}`;
    const tmdbId = req.media?.tmdbId;

    // Decide whether this iteration will actually emit a notification before
    // we spend a TMDB lookup — skipping the fetch for the no-op case on the
    // first run keeps poll cycles cheap.
    const willCreate = !prev && isNew;
    const willStatusChange =
      !!prev &&
      prev.reqStatus !== reqStatus &&
      (reqStatus === SEERR_REQUEST_STATUS.APPROVED ||
        reqStatus === SEERR_REQUEST_STATUS.DECLINED ||
        reqStatus === SEERR_REQUEST_STATUS.FAILED);
    const willBecomeAvailable =
      !!prev &&
      mediaStatus === SEERR_MEDIA_STATUS.AVAILABLE &&
      prev.mediaStatus < SEERR_MEDIA_STATUS.AVAILABLE &&
      !wasAvailable(prev);

    let detail = null;
    if ((willCreate || willStatusChange || willBecomeAvailable) && tmdbId) {
      try {
        detail = await getCachedSeerrMediaDetail(client, req.type, tmdbId);
      } catch (error) {
        logger.debug('Seerr media detail lookup failed', { error, requestId: req.id }, { scope: 'polling' });
      }
    }
    const mediaLabel = formatSeerrMediaLabel(req, detail);
    const title = detail?.title ?? detail?.name ?? null;
    const metadataBase = {
      source: 'seerr' as const,
      id: req.id,
      tmdbId,
      mediaType: req.type,
      title,
      redirect: '/requests',
    };

    // The Helprr user behind this Seerr request (if linked); status updates are
    // owned by them, with admins copied in.
    const seerrId = req.requestedBy?.id;
    const ownerId = seerrId != null ? ownerBySeerrId.get(String(seerrId)) ?? null : null;
    const ownerAndAdmins = Array.from(new Set([...(ownerId ? [ownerId] : []), ...adminIds]));

    if (!prev) {
      if (!willCreate) continue;
      // A brand-new request notifies approvers (admins), not the requester.
      await notifyAndLog({
        eventType: 'requestCreated',
        title: 'New Request',
        body: `${requesterLabel} requested ${mediaLabel}`,
        metadata: metadataBase,
        url: '/requests',
        userIds: adminIds.length ? adminIds : undefined,
      }, { service: 'seerr', reason: 'request-created', requestId: req.id });
      continue;
    }

    if (prev.reqStatus !== reqStatus) {
      if (reqStatus === SEERR_REQUEST_STATUS.APPROVED) {
        await notifyAndLog({
          eventType: 'requestApproved',
          title: 'Request Approved',
          body: `${requesterLabel}'s request for ${mediaLabel} was approved`,
          metadata: metadataBase,
          url: '/requests',
          userIds: ownerAndAdmins.length ? ownerAndAdmins : undefined,
          ownerUserId: ownerId,
        }, { service: 'seerr', reason: 'request-approved', requestId: req.id });
      } else if (reqStatus === SEERR_REQUEST_STATUS.DECLINED) {
        await notifyAndLog({
          eventType: 'requestDeclined',
          title: 'Request Declined',
          body: `${requesterLabel}'s request for ${mediaLabel} was declined`,
          metadata: metadataBase,
          url: '/requests',
          userIds: ownerAndAdmins.length ? ownerAndAdmins : undefined,
          ownerUserId: ownerId,
        }, { service: 'seerr', reason: 'request-declined', requestId: req.id });
      } else if (reqStatus === SEERR_REQUEST_STATUS.FAILED) {
        await notifyAndLog({
          eventType: 'requestFailed',
          title: 'Request Failed',
          body: `${requesterLabel}'s request for ${mediaLabel} failed`,
          metadata: metadataBase,
          url: '/requests',
          userIds: ownerAndAdmins.length ? ownerAndAdmins : undefined,
          ownerUserId: ownerId,
        }, { service: 'seerr', reason: 'request-failed', requestId: req.id });
      }
    }

    if (willBecomeAvailable) {
      await notifyAndLog({
        eventType: 'requestAvailable',
        title: 'Request Available',
        body: `${mediaLabel} is now available (requested by ${requesterLabel})`,
        metadata: metadataBase,
        url: '/requests',
        userIds: ownerAndAdmins.length ? ownerAndAdmins : undefined,
        ownerUserId: ownerId,
      }, { service: 'seerr', reason: 'request-available', requestId: req.id });
    }
  }

  const nextSnapshots: Snapshot[] = requests.map((r) => {
    const mediaStatus = requestedMediaStatus(r);
    const availableSeen = mediaStatus === SEERR_MEDIA_STATUS.AVAILABLE || availableBefore.has(r.id);
    return {
      id: r.id,
      reqStatus: Number(r.status),
      mediaStatus,
      ...(r.is4k ? { is4k: true as const } : {}),
      ...(availableSeen ? { availableSeen: true as const } : {}),
    };
  });

  // Only a full window has older requests behind it (the newest ids are read
  // first); any other request it lacks was deleted.
  if (requests.length === REQUEST_WINDOW) {
    const oldestId = Math.min(...requests.map((r) => r.id));
    const older = seenAvailable
      .filter((s) => s.id < oldestId)
      .sort((a, b) => b.id - a.id)
      .slice(0, OLDER_AVAILABLE_CAP);
    nextSnapshots.push(...older.map((s) => ({ ...s, availableSeen: true as const, outsideWindow: true as const })));
  }

  await prisma.pollingState.update({
    where: { serviceConnectionId: connection.id },
    data: { lastQueueIds: nextSnapshots as unknown as object },
  });
  logger.debug('Seerr polling state updated', {
    requestCount: nextSnapshots.length,
  }, { scope: 'polling' });

  // Nav badge: pending approvals. The top-50 window above can miss older
  // pending items, so use the dedicated count endpoint for an accurate number.
  try {
    const counts = await client.getRequestCount();
    await writeBadgeSlice('requests', 'seerr', {
      total: counts.pending,
      attention: counts.pending,
    });
  } catch (error) {
    noteJobFailure(error);
    logger.debug('Seerr request-count badge fetch failed', { error }, { scope: 'polling' });
  }
}
