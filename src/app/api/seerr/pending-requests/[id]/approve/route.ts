import { NextRequest, NextResponse } from 'next/server';
import { isAxiosError } from 'axios';
import { prisma } from '@/lib/db';
import { requireUserCapability } from '@/lib/auth';
import { getSeerrClient } from '@/lib/service-helpers';
import { withApiLogging } from '@/lib/api-logger';
import { logger } from '@/lib/logger';
import { CHOICES_UNCHECKED, findUnofferedChoices } from '@/lib/seerr-helpers';
import { seerrRequestFor } from '@/lib/seerr-own-request';
import { choiceNames } from '@/lib/seerr-choices';
import { approvedInSeerr, notifyRequestApproved, settleWaitingRequests, type ApprovedTitle } from '@/lib/seerr-waiting-requests';
import { SEERR_REQUEST_STATUS } from '@/types/seerr';
import { rememberApprovedHere } from '@/lib/cache/seerr-approved-here';

function parseTags(value: unknown): number[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((t): t is number => Number.isInteger(t) && (t as number) >= 0);
}

function parseSeasons(value: unknown): number[] | 'all' | undefined {
  if (value === undefined) return undefined;
  if (value === 'all') return 'all';
  if (!Array.isArray(value)) return undefined;
  const out: number[] = [];
  for (const e of value) {
    if (!Number.isInteger(e) || (e as number) < 0) return undefined;
    out.push(e as number);
  }
  return out;
}

/** What the admin sent for a choice, null for none (Seerr's default); what is stored when they sent nothing. */
function choose<T>(sent: unknown, isValue: (value: unknown) => value is T, stored: T | null): T | undefined {
  if (sent === null) return undefined;
  return isValue(sent) ? sent : stored ?? undefined;
}
const isNumber = (value: unknown): value is number => typeof value === 'number';
const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';

// Longer than the Seerr client's own 30 seconds, and the 8 for what it already has.
const APPROVE_TIMEOUT_MS = 40_000;

// Approve a Helprr-pending request: create it in Seerr (with optional admin
// override edits) attributed to the original member, then drop the local row.
async function postHandler(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const auth = await requireUserCapability('requests.approve');
  if (!auth.ok) return auth.response;

  const { id } = await params;
  const pending = await prisma.pendingRequest.findUnique({ where: { id }, include: { user: { select: { displayName: true } } } });
  if (!pending) return NextResponse.json({ error: 'Not found' }, { status: 404 });

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;

  // Body overrides win over the member's stored choices; fall back to stored.
  // The notification button sends no body, so it uses the stored ones.
  const storedSeasons = Array.isArray(pending.seasons) ? (pending.seasons as number[]) : undefined;
  const seasons = parseSeasons(body.seasons) ?? storedSeasons;
  const storedTags = Array.isArray(pending.tags) ? (pending.tags as number[]) : undefined;
  const tags = body.tags === null ? undefined : parseTags(body.tags) ?? storedTags;

  // Attribution: admin "Request As" override, else the member's snapshot id.
  const attributeUserId =
    typeof body.requestAs === 'number' && body.requestAs > 0
      ? body.requestAs
      : pending.seerrUserId
        ? Number.parseInt(pending.seerrUserId, 10)
        : undefined;

  const mediaType = pending.mediaType as 'movie' | 'tv';

  const serverId = choose(body.serverId, isNumber, pending.serverId);
  const profileId = choose(body.profileId, isNumber, pending.profileId);
  const rootFolder = choose(body.rootFolder, isText, pending.rootFolder);
  const languageProfileId = choose(body.languageProfileId, isNumber, pending.languageProfileId);

  // The stored choices are the member's, and may be older than the check they now
  // pass when a request is parked, or Seerr may have changed since. One that Seerr
  // does not offer is never sent, also not when the body repeats it; the row stays
  // for the admin to choose again. What an admin chose instead is theirs; an approver
  // who is no admin gets everything checked, as when a member makes a request.
  const isAdmin = auth.user.role === 'admin';
  const fromMember = {
    profileId: !isAdmin || profileId === pending.profileId ? profileId : undefined,
    rootFolder: !isAdmin || rootFolder === pending.rootFolder ? rootFolder : undefined,
    languageProfileId: !isAdmin || languageProfileId === pending.languageProfileId ? languageProfileId : undefined,
    tags: isAdmin ? tags?.filter((tag) => storedTags?.includes(tag)) : tags,
  };
  const serverFromMember = !isAdmin || serverId === pending.serverId;
  const anyFromMember = serverFromMember || fromMember.profileId !== undefined
    || fromMember.rootFolder !== undefined || fromMember.languageProfileId !== undefined || !!fromMember.tags?.length;
  if (anyFromMember) {
    const refused = await findUnofferedChoices(mediaType, pending.is4k, { serverId, ...fromMember });
    if (!refused) return NextResponse.json({ error: CHOICES_UNCHECKED }, { status: 503 });
    // A server the admin chose is not the member's, only what goes with it is.
    const refusedNames = choiceNames(serverFromMember ? refused : { ...refused, serverId: null });
    if (refusedNames) {
      return NextResponse.json(
        { error: `Seerr does not offer the ${refusedNames} chosen for this request. Choose again to approve it.` },
        { status: 409 }
      );
    }
  }

  try {
    const client = await getSeerrClient();
    let created = null as Awaited<ReturnType<typeof client.createRequest>> | null;
    let approved = null as ApprovedTitle | null;
    let refusal = null as string | null;
    // The row stays locked until Seerr has answered, so a second approval or a decline at the
    // same moment finds it taken. When Seerr refuses, the row is still there for another try.
    await prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<unknown[]>`SELECT 1 AS "found" FROM "PendingRequest" WHERE "id" = ${id} FOR UPDATE SKIP LOCKED`;
      if (locked.length === 0) return;
      const title = { mediaType, tmdbId: pending.tmdbId, is4k: pending.is4k };
      const answer = await client.createRequest({
        mediaType,
        mediaId: pending.tmdbId,
        is4k: pending.is4k,
        seasons,
        userId: Number.isInteger(attributeUserId) ? attributeUserId : undefined,
        serverId,
        profileId,
        rootFolder,
        languageProfileId,
        tags,
      }).catch((error: unknown) => {
        if (isAxiosError(error) && error.response?.status === 409) return error.response.data as { message?: unknown } | string | null;
        throw error;
      });
      if (answer && typeof answer === 'object' && 'id' in answer) {
        created = answer;
        approved = {
          ...title,
          // The seasons Seerr took; one it already had is not among them.
          seasons: (answer.seasons ?? []).map((season) => season.seasonNumber),
          allSeasons: !Array.isArray(seasons) || seasons.length === 0,
        };
      } else {
        // Seerr has the title already. Approved elsewhere (in Seerr itself), it is this request's answer too.
        approved = await approvedInSeerr(client, { ...title, seasons }).catch(() => null);
        if (!approved) {
          const message = answer && typeof answer === 'object' ? answer.message : null;
          refusal = typeof message === 'string' ? message : 'Seerr rejected the request';
          return;
        }
      }
      await tx.pendingRequest.delete({ where: { id } });
    }, { timeout: APPROVE_TIMEOUT_MS }).catch(async (error: unknown) => {
      if (!approved) throw error;
      // Seerr has the request, so it is approved whatever happened to the row.
      await prisma.pendingRequest.deleteMany({ where: { id } }).catch(() => {});
    });
    if (!approved) {
      return NextResponse.json({ error: refusal ?? 'This request is being handled right now. Reload to see it.' }, { status: 409 });
    }

    if (created && Number(created.status) === SEERR_REQUEST_STATUS.APPROVED) await rememberApprovedHere(created.id);

    await notifyRequestApproved(pending);
    await settleWaitingRequests(approved, pending.userId);

    return NextResponse.json({ request: created && seerrRequestFor(auth.user, created) });
  } catch (error) {
    logger.error(
      'Pending-request approval failed',
      error instanceof Error ? { message: error.message } : { error },
      { scope: 'api/seerr/pending-requests/[id]/approve' }
    );
    if (isAxiosError(error) && error.response && error.response.status < 500) {
      const data = error.response.data as { message?: unknown } | undefined;
      const message = typeof data?.message === 'string' ? data.message : 'Seerr rejected the request';
      // A 401 is Seerr turning Helprr's key down; from this API it would mean the session ended.
      return NextResponse.json({ error: message }, { status: error.response.status === 401 ? 502 : error.response.status });
    }
    return NextResponse.json({ error: 'Failed to approve request' }, { status: 500 });
  }
}

export const POST = withApiLogging(postHandler, 'api/seerr/pending-requests/[id]/approve');
