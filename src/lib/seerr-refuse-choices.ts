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
 * among what Seerr offers; what kind of request it is, Seerr says, not the page.
 */
export async function refuseUnofferedEdit(
  user: { role: string },
  client: SeerrClient,
  requestId: number,
  choices: SeerrChoices,
): Promise<NextResponse | null> {
  if (user.role === 'admin') return null;
  const { type, is4k } = await client.getRequest(requestId);
  return refuseUnoffered(type, is4k === true, choices);
}
