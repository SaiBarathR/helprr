import { isDeepStrictEqual } from 'node:util';
import { NextResponse } from 'next/server';

/**
 * A page that saves a whole document sends back, as `loaded`, what it was opened with. When something else
 * is stored by now, saving would silently undo that change, so the save is refused.
 *
 * Compare and write in one transaction, with the row locked first. A client that sends no `loaded`
 * (an API client, a page from before an update) is not checked.
 */
export function isOutOfDate(loaded: unknown, stored: unknown): boolean {
  return loaded !== undefined && !isDeepStrictEqual(asJson(loaded), asJson(stored));
}

// The page got its copy as JSON, which drops keys that are undefined.
const asJson = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

export const STALE_SETTINGS = 'These settings changed since you opened them, so nothing was saved. Load the current ones, which replaces your edits, and try again.';

export function staleSaveResponse(error = STALE_SETTINGS): NextResponse {
  return NextResponse.json({ error }, { status: 409 });
}
