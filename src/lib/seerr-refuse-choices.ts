import { NextResponse } from 'next/server';
import { choiceNames, type SeerrChoices } from '@/lib/seerr-choices';
import type { SeerrClient } from '@/lib/seerr-client';
import { CHOICES_UNCHECKED, findUnofferedChoices } from '@/lib/seerr-helpers';

/** The answer to choices Seerr does not offer, or cannot confirm just now; null when they may be sent. */
export async function refuseUnoffered(mediaType: 'movie' | 'tv', is4k: boolean, choices: SeerrChoices): Promise<NextResponse | null> {
  const refused = await findUnofferedChoices(mediaType, is4k, choices);
  if (!refused) return NextResponse.json({ error: CHOICES_UNCHECKED }, { status: 503 });
  const refusedNames = choiceNames(refused);
  if (!refusedNames) return null;
  return NextResponse.json(
    { error: `Seerr does not offer the chosen ${refusedNames}. Choose again.` },
    { status: 400 }
  );
}

/**
 * The same for a request already in Seerr. An approver who is no admin chooses only
 * among what Seerr offers. What the request has already is no choice of theirs, so it
 * stays, except on another server, where it means something else. What kind of request
 * it is and its server, Seerr says, not the page.
 */
export async function refuseUnofferedEdit(
  user: { role: string },
  client: SeerrClient,
  requestId: number,
  sent: SeerrChoices,
): Promise<NextResponse | null> {
  if (user.role === 'admin') return null;
  const stored = await client.getRequest(requestId);
  const serverId = sent.serverId ?? stored.serverId;
  const moved = serverId != null && serverId !== stored.serverId;
  const check = <T,>(value: T | undefined | null, kept: T | undefined | null) => (moved ? value ?? kept : value === kept ? null : value);
  const choices = {
    profileId: check(sent.profileId, stored.profileId),
    rootFolder: check(sent.rootFolder, stored.rootFolder),
    // One it has may stay on a move too: Sonarr 4 offers none to choose instead. The sheet asks where there are some.
    languageProfileId: sent.languageProfileId === stored.languageProfileId && !moved ? null : sent.languageProfileId,
    tags: moved ? sent.tags ?? stored.tags : sent.tags?.filter((tag) => !stored.tags?.includes(tag)),
  };
  const changed = moved || choices.profileId != null || !!choices.rootFolder
    || choices.languageProfileId != null || !!choices.tags?.length;
  return changed ? refuseUnoffered(stored.type, stored.is4k === true, { serverId, ...choices }) : null;
}
