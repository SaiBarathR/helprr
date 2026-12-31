import { NextResponse } from 'next/server';
import { SESSION_ENDED_HEADER } from '@/lib/session-policy';

/**
 * The answer to an API request whose session is missing, expired, revoked or
 * its user's no longer active. The browser goes to Login on this one, from any
 * request (watchForEndedSession), so nothing else may use it: a refused
 * password, code or upstream app is a 401 without the header, or better a 403,
 * 409 or 502.
 */
export function sessionEndedResponse(): NextResponse {
  return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: { [SESSION_ENDED_HEADER]: '1' } });
}
