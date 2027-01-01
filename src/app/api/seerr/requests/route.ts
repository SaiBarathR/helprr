import { NextRequest, NextResponse } from 'next/server';
import { isAxiosError } from 'axios';
import { prisma } from '@/lib/db';
import { getSeerrClient, getTMDBClient } from '@/lib/service-helpers';
import { requireUserCapability } from '@/lib/auth';
import { can } from '@/lib/permissions';
import { notifyEvent } from '@/lib/notification-service';
import { withApiLogging } from '@/lib/api-logger';
import { logger } from '@/lib/logger';
import { tmdbImageUrl } from '@/lib/discover';
import { getLibraryLookups } from '@/lib/watchlist-library-lookup';
import { CHOICES_UNCHECKED, findUnofferedChoices, getCachedSeerrMediaDetail, withVersion } from '@/lib/seerr-helpers';
import { ownSeerrRequest } from '@/lib/seerr-own-request';
import { choiceNames, type SeerrChoices } from '@/lib/seerr-choices';
import { parseInt32, parseSkipTake } from '@/lib/pagination';
import type {
  EnrichedSeerrRequest,
  SeerrRequestFilter,
  SeerrRequestSort,
  SeerrSortDirection,
} from '@/types/seerr';
import { upstreamErrorResponse } from '@/lib/api-error';
import { recordRequestEvent } from '@/lib/recommendations/events';
import { takeUserQuota, type UserQuota } from '@/lib/user-quota';

const VALID_FILTERS: SeerrRequestFilter[] = [
  'all',
  'approved',
  'pending',
  'available',
  'processing',
  'unavailable',
  'failed',
  'completed',
  'deleted',
];

function parseFilter(value: string | null): SeerrRequestFilter | undefined {
  if (!value) return undefined;
  return (VALID_FILTERS as string[]).includes(value) ? (value as SeerrRequestFilter) : undefined;
}

const MAX_PAGE_SIZE = 1000;

async function getHandler(request: NextRequest): Promise<NextResponse> {
  const auth = await requireUserCapability('requests.view');
  if (!auth.ok) return auth.response;

  try {
    const sp = request.nextUrl.searchParams;

    // Approvers may filter by any user or see all (?requestedBy= omitted).
    // Everyone else only sees their linked Seerr user's requests.
    let requestedBy: number | undefined;
    if (can(auth.user, 'requests.approve')) {
      requestedBy = parseInt32(sp.get('requestedBy'), { min: 1 });
    } else {
      const own = auth.user.seerrUserId ? Number.parseInt(auth.user.seerrUserId, 10) : NaN;
      if (!Number.isInteger(own)) {
        return NextResponse.json({
          results: [],
          pageInfo: { page: 1, pages: 0, pageSize: 0, results: 0 },
          linked: false,
        });
      }
      requestedBy = own;
    }

    const mediaTypeRaw = sp.get('mediaType');
    const mediaType =
      mediaTypeRaw === 'movie' || mediaTypeRaw === 'tv' ? mediaTypeRaw : undefined;

    const client = await getSeerrClient();
    const data = await client.listRequests({
      ...parseSkipTake(sp, { defaultTake: 50, maxTake: MAX_PAGE_SIZE }),
      filter: parseFilter(sp.get('filter')) ?? 'all',
      sort: (sp.get('sort') === 'modified' ? 'modified' : 'added') as SeerrRequestSort,
      sortDirection: (sp.get('sortDirection') === 'asc' ? 'asc' : 'desc') as SeerrSortDirection,
      requestedBy,
      mediaType,
    });

    // Best-effort library lookup so we can deep-link each request into Helprr's
    // own /movies/{id} or /series/{id} page when the media already exists in
    // Sonarr/Radarr. Failures are non-fatal — rows just don't get the helprr id.
    const lookups = await getLibraryLookups({
      tmdbMovie: true,
      tvdbSeries: true,
      tmdbSeries: true,
    }).catch(() => null);

    const enriched = await Promise.all(
      data.results.map(async (record): Promise<EnrichedSeerrRequest> => {
        const req = auth.user.role === 'admin' ? record : ownSeerrRequest(record);
        const tmdbId = req.media?.tmdbId;
        const tvdbId = req.media?.tvdbId ?? null;

        let helprr: { type: 'movie' | 'series'; id: number; instanceId: string } | null = null;
        if (lookups) {
          if (req.type === 'movie' && tmdbId) {
            const ref = lookups.radarrByTmdbId.get(tmdbId);
            if (ref) helprr = { type: 'movie', id: ref.id, instanceId: ref.instanceId };
          } else if (req.type === 'tv') {
            const byTvdb = tvdbId ? lookups.sonarrByTvdbId.get(tvdbId) : undefined;
            const byTmdb = tmdbId ? lookups.sonarrByTmdbId.get(tmdbId) : undefined;
            const ref = byTvdb ?? byTmdb;
            if (ref) helprr = { type: 'series', id: ref.id, instanceId: ref.instanceId };
          }
        }

        if (!tmdbId) {
          return {
            ...req,
            enriched: { title: null, year: null, posterUrl: null, helprr },
          };
        }
        // Per-item enrichment is best-effort: a single TMDB detail failure must
        // not 500 the whole list (the row just renders without metadata).
        const detail = await getCachedSeerrMediaDetail(client, req.type, tmdbId).catch(() => null);
        const dateStr = req.type === 'movie' ? detail?.releaseDate : detail?.firstAirDate;
        const year = dateStr ? Number.parseInt(dateStr.slice(0, 4), 10) || null : null;
        return {
          ...req,
          enriched: {
            title: detail?.title ?? detail?.name ?? null,
            year,
            posterUrl: tmdbImageUrl(detail?.posterPath ?? null, 'w300'),
            helprr,
          },
        };
      })
    );

    return NextResponse.json({
      pageInfo: data.pageInfo,
      results: enriched,
    });
  } catch (error) {
    return upstreamErrorResponse(error, 'Failed to fetch requests');
  }
}

interface CreateBody {
  mediaType?: unknown;
  tmdbId?: unknown;
  is4k?: unknown;
  seasons?: unknown;
  // Advanced overrides (Seerr "Advanced" section).
  serverId?: unknown;
  profileId?: unknown;
  rootFolder?: unknown;
  languageProfileId?: unknown;
  tags?: unknown;
  // Admin-only: attribute the request to a specific Seerr user ("Request As").
  requestAs?: unknown;
}

function parseTags(value: unknown): number[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out = value.filter((t): t is number => Number.isInteger(t) && (t as number) >= 0);
  return out;
}

function parseSeasons(value: unknown): number[] | 'all' | undefined {
  if (value === undefined) return undefined;
  if (value === 'all') return 'all';
  if (!Array.isArray(value)) return undefined;
  const cleaned: number[] = [];
  for (const entry of value) {
    if (!Number.isInteger(entry) || (entry as number) < 0) return undefined;
    cleaned.push(entry as number);
  }
  return cleaned;
}

/** What `lookup` answers within `ms`; undefined when it fails or is late. */
async function answerWithin<T>(ms: number, lookup: () => Promise<T>): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), ms);
  });
  try {
    return await Promise.race([lookup().catch(() => undefined), late]);
  } finally {
    clearTimeout(timer);
  }
}

// The request waits for this lookup, so a slow TMDB (its own timeout is 10 s)
// must not hold it: past this, the request is recorded without genres, and a
// later request of the title adds them.
const GENRE_LOOKUP_TIMEOUT_MS = 2_000;

/** The title's TMDB genre names, as recommendations name them; undefined when TMDB cannot say in time. */
function requestedGenres(mediaType: 'movie' | 'tv', tmdbId: number): Promise<string[] | undefined> {
  return answerWithin(GENRE_LOOKUP_TIMEOUT_MS, async () => {
    const tmdb = await getTMDBClient();
    const detail = mediaType === 'movie' ? await tmdb.movieDetails(tmdbId) : await tmdb.tvDetails(tmdbId);
    return (detail.genres ?? []).map((genre) => genre.name).filter(Boolean);
  });
}

// Past this, the request is parked without a name.
const TITLE_LOOKUP_TIMEOUT_MS = 4_000;

/**
 * The title as Seerr names it, never as the member's request does: it goes into
 * every admin's push. Null when Seerr cannot say in time, and the notices then
 * read "a movie" or "a series".
 */
async function requestedTitle(mediaType: 'movie' | 'tv', tmdbId: number): Promise<string | null> {
  // Not the shared detail cache: it keeps a failure for ten minutes, which would
  // leave the title nameless after Seerr is back.
  const detail = await answerWithin(TITLE_LOOKUP_TIMEOUT_MS, async () =>
    (await getSeerrClient()).getMediaDetail(mediaType, tmdbId));
  return detail?.title ?? detail?.name ?? null;
}

// Every parked request pushes to every admin, so one member can have this many
// waiting, and can try this many an hour (cancelling one frees its place, and a
// refused try counts too).
const MAX_PENDING_PER_USER = 50;
const PARK_QUOTA: UserQuota = { name: 'seerr:pending-requests', max: 50, windowMs: 60 * 60 * 1000 };

/** Whether a title's waiting requests together already ask for all of a new one. Null seasons are all of them. */
function alreadyAsked(mediaType: 'movie' | 'tv', waiting: Array<{ seasons: unknown }>, wanted: number[] | null): boolean {
  if (waiting.length === 0) return false;
  if (mediaType === 'movie' || waiting.some((row) => !Array.isArray(row.seasons))) return true;
  const asked = new Set(waiting.flatMap((row) => row.seasons as number[]));
  return wanted !== null && wanted.every((season) => asked.has(season));
}

// A request is a taste signal for the person who made it, from any surface:
// not for one an admin makes as someone else, and only for a user who has
// recommendations. The profile learns from its genres. Recording it never
// fails the request.
async function noteRequestForRecommendations(
  user: Parameters<typeof can>[0] & { id: string },
  requestedAsOther: boolean,
  mediaType: 'movie' | 'tv',
  tmdbId: number,
): Promise<void> {
  if (requestedAsOther || !can(user, 'recommendations.view')) return;
  try {
    await recordRequestEvent(user.id, mediaType, tmdbId, () => requestedGenres(mediaType, tmdbId));
  } catch (err) {
    logger.warn('Request not recorded for recommendations', { err }, { scope: 'api/seerr/requests' });
  }
}

/** The answer to a member's request with an option Seerr does not offer, or cannot confirm; null when all are fine. */
async function refuseUnoffered(mediaType: 'movie' | 'tv', is4k: boolean, choices: SeerrChoices): Promise<NextResponse | null> {
  const refused = await findUnofferedChoices(mediaType, is4k, choices);
  if (!refused) return NextResponse.json({ error: CHOICES_UNCHECKED }, { status: 503 });
  const refusedNames = choiceNames(refused);
  if (!refusedNames) return null;
  return NextResponse.json(
    { error: `Seerr does not offer the chosen ${refusedNames}. Choose again.` },
    { status: 400 }
  );
}

async function postHandler(request: NextRequest): Promise<NextResponse> {
  const auth = await requireUserCapability('requests.create');
  if (!auth.ok) return auth.response;

  // Attribute to the caller's linked Seerr user. Non-admins must be linked
  // (otherwise the request would silently land on the admin's quota); admins
  // attribute to themselves when linked, else fall back to the API key's user.
  let attributeUserId: number | undefined;
  if (auth.user.seerrUserId) {
    const parsed = Number.parseInt(auth.user.seerrUserId, 10);
    if (Number.isInteger(parsed)) attributeUserId = parsed;
  }
  if (auth.user.role !== 'admin' && attributeUserId === undefined) {
    return NextResponse.json(
      { error: 'Your account is not linked to a Seerr user. Ask your admin to link it.' },
      { status: 409 }
    );
  }

  let body: CreateBody;
  try {
    body = (await request.json()) as CreateBody;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const mediaType = body.mediaType;
  if (mediaType !== 'movie' && mediaType !== 'tv') {
    return NextResponse.json(
      { error: "mediaType must be 'movie' or 'tv'" },
      { status: 400 }
    );
  }
  const tmdbId = typeof body.tmdbId === 'number' ? body.tmdbId : Number(body.tmdbId);
  if (!Number.isInteger(tmdbId) || tmdbId <= 0) {
    return NextResponse.json({ error: 'tmdbId must be a positive integer' }, { status: 400 });
  }
  const is4k = body.is4k === true;
  const parsedSeasons = parseSeasons(body.seasons);
  if (body.seasons !== undefined && parsedSeasons === undefined) {
    return NextResponse.json(
      { error: "seasons must be 'all' or an array of non-negative integers" },
      { status: 400 }
    );
  }
  // An empty array means "no seasons specified" — fall back to the 'all' default
  // (createRequest sends 'all') rather than forwarding a zero-season request.
  const seasons =
    Array.isArray(parsedSeasons) && parsedSeasons.length === 0 ? undefined : parsedSeasons;

  // Admins may attribute the request to another Seerr user via "Request As";
  // members are always pinned to their own linked account (set above).
  let requestedAsOther = false;
  if (auth.user.role === 'admin' && typeof body.requestAs === 'number' && Number.isInteger(body.requestAs) && body.requestAs > 0) {
    requestedAsOther = body.requestAs !== attributeUserId;
    attributeUserId = body.requestAs;
  }

  const overrides = {
    serverId: typeof body.serverId === 'number' ? body.serverId : undefined,
    profileId: typeof body.profileId === 'number' ? body.profileId : undefined,
    rootFolder: typeof body.rootFolder === 'string' && body.rootFolder ? body.rootFolder : undefined,
    languageProfileId: typeof body.languageProfileId === 'number' ? body.languageProfileId : undefined,
    tags: parseTags(body.tags),
  };

  // Approval gate: anyone WITHOUT requests.autoApprove (members by default) has
  // their request parked in Helprr for admin approval instead of hitting Seerr
  // — Seerr's API would auto-approve it (approval follows the admin API key, not
  // the attributed user). Admins (and members granted the capability) go straight through.
  if (!can(auth.user, 'requests.autoApprove')) {
    if (!(await takeUserQuota(PARK_QUOTA, auth.user.id))) {
      return NextResponse.json({ error: 'Too many requests in the last hour. Try again later.' }, { status: 429 });
    }
    const wantedSeasons = Array.isArray(seasons) ? seasons : null;
    const [title, refused] = await Promise.all([
      requestedTitle(mediaType, tmdbId),
      refuseUnoffered(mediaType, is4k, overrides),
    ]);
    if (refused) return refused;

    const parked = await prisma.$transaction(async (tx) => {
      // One at a time per member, so a double tap cannot pass the checks twice.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`pending-request:${auth.user.id}`}))`;
      const waiting = await tx.pendingRequest.findMany({
        where: { userId: auth.user.id },
        select: { mediaType: true, tmdbId: true, is4k: true, seasons: true },
      });
      const sameTitle = waiting.filter((row) => row.mediaType === mediaType && row.tmdbId === tmdbId && row.is4k === is4k);
      if (alreadyAsked(mediaType, sameTitle, wantedSeasons)) {
        return { status: 409, error: 'You already requested this. It is waiting for approval.' };
      }
      if (waiting.length >= MAX_PENDING_PER_USER) {
        return {
          status: 429,
          error: `You have ${waiting.length} requests waiting for approval. Cancel one or wait for an admin to answer.`,
        };
      }
      return tx.pendingRequest.create({
        data: {
          userId: auth.user.id,
          mediaType,
          tmdbId,
          title,
          is4k,
          seasons: wantedSeasons ?? undefined,
          serverId: overrides.serverId,
          profileId: overrides.profileId,
          rootFolder: overrides.rootFolder ?? null,
          languageProfileId: overrides.languageProfileId,
          tags: overrides.tags ?? undefined,
          seerrUserId: attributeUserId != null ? String(attributeUserId) : null,
        },
        select: { id: true },
      });
    });
    if ('error' in parked) return NextResponse.json({ error: parked.error }, { status: parked.status });

    // Notify every active admin that there's something to approve.
    const adminIds = (
      await prisma.user.findMany({
        where: { role: 'admin', status: 'active' },
        select: { id: true },
      })
    ).map((u) => u.id);
    await notifyEvent({
      eventType: 'requestCreated',
      title: 'New request to approve',
      body: `${auth.user.displayName} requested ${withVersion(title ?? (mediaType === 'tv' ? 'a series' : 'a movie'), is4k)}`,
      // Deep-link to the pending item so a notification tap (the iOS path, where
      // action buttons aren't shown) opens the approve sheet directly.
      url: `/requests?focus=${parked.id}`,
      metadata: { source: 'helprr-pending', id: parked.id, tmdbId, mediaType, redirect: `/requests?focus=${parked.id}` },
      userIds: adminIds.length ? adminIds : undefined,
    }).catch((err) => logger.warn('Pending-request notify failed', { err }, { scope: 'api/seerr/requests' }));

    await noteRequestForRecommendations(auth.user, requestedAsOther, mediaType, tmdbId);
    return NextResponse.json({ pending: true, id: parked.id });
  }

  // A member who may skip the approval still chooses only among what Seerr offers.
  if (auth.user.role !== 'admin') {
    const refused = await refuseUnoffered(mediaType, is4k, overrides);
    if (refused) return refused;
  }

  try {
    const client = await getSeerrClient();
    const created = await client.createRequest({
      mediaType,
      mediaId: tmdbId,
      is4k,
      seasons,
      userId: attributeUserId,
      ...overrides,
    });
    await noteRequestForRecommendations(auth.user, requestedAsOther, mediaType, tmdbId);
    return NextResponse.json({ request: auth.user.role === 'admin' ? created : ownSeerrRequest(created) });
  } catch (error) {
    logger.error(
      'Seerr create request failed',
      error instanceof Error
        ? { message: error.message, stack: error.stack }
        : { error },
      { scope: 'api/seerr/requests' }
    );
    // Surface client-level upstream errors (e.g. 409 "already requested",
    // 400 validation) with Seerr's own status + message so the caller can tell
    // a duplicate from a genuine fault. Seerr's message is user-facing API
    // copy, not sensitive internals. Anything else stays a generic 500.
    if (isAxiosError(error) && error.response && error.response.status < 500) {
      const data = error.response.data as { message?: unknown } | undefined;
      const message =
        typeof data?.message === 'string' ? data.message : 'Seerr rejected the request';
      // A 401 is Seerr turning Helprr's key down; from this API it would mean the session ended.
      return NextResponse.json({ error: message }, { status: error.response.status === 401 ? 502 : error.response.status });
    }
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

export const GET = withApiLogging(getHandler, 'api/seerr/requests');
export const POST = withApiLogging(postHandler, 'api/seerr/requests');
