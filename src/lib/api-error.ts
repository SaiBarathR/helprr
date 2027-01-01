import { isAxiosError } from 'axios';
import { NextResponse } from 'next/server';
import { ConfigurationError, InstanceNotFoundError, TmdbNotConfiguredError } from '@/lib/config-error';
import { JellyfinNotConnectedError, JellyfinNotLinkedError } from '@/lib/service-helpers';
import { invalidateJellyfinToken } from '@/lib/jellyfin-token';

/**
 * Convert a caught error into a client-safe JSON response. Upstream failures
 * (Axios network errors) carry internal detail like
 * `connect ECONNREFUSED 192.168.1.10:8989`, so the raw message is logged
 * server-side and never echoed to the client. An upstream 404 maps to a 404
 * instead of a 500 so a nonexistent id isn't reported as a server error.
 */
export function upstreamErrorResponse(error: unknown, fallback: string): NextResponse {
  console.error(`[api] ${fallback}:`, error instanceof Error ? error.message : error);

  if (isAxiosError(error) && error.response?.status === 404) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }

  // A link or a saved reminder can outlive the instance it names.
  if (error instanceof InstanceNotFoundError) {
    return NextResponse.json({ error: 'This instance is no longer connected' }, { status: 404 });
  }

  // Intentional, user-facing configuration guidance — contains no upstream
  // detail and the settings UI relies on seeing it verbatim.
  if (error instanceof ConfigurationError) {
    return NextResponse.json({ error: error.message }, { status: error instanceof TmdbNotConfiguredError ? 409 : 500 });
  }

  return NextResponse.json({ error: fallback }, { status: 500 });
}

/**
 * The one response the playback JSON routes (stream info, session,
 * stop-encodings) give when they cannot act as the member: they have no
 * Jellyfin token, no identity link, or Jellyfin has stopped accepting the token. The player watches for this exact code and
 * shows the connect gate in place of the video.
 *
 * A 401 from Jellyfin means the token was revoked upstream (an admin
 * deleting the device in Dashboard → Devices does it silently), so the stored
 * copy is dropped here — that revocation has no other signal. A 403 is a token
 * Jellyfin knows and an account it will not serve now, such as one outside its
 * access schedule: signing in again would not help, and is refused too.
 *
 * Returns null when the error is something else, so callers fall through to
 * their normal handling.
 */
export async function jellyfinConnectGateResponse(
  user: { id: string; jellyfinToken: string | null },
  error: unknown,
): Promise<NextResponse | null> {
  const needsConnect =
    error instanceof JellyfinNotConnectedError || error instanceof JellyfinNotLinkedError;

  if (isAxiosError(error) && error.response?.status === 403) {
    return NextResponse.json({ error: 'Jellyfin does not let your account watch right now.' }, { status: 403 });
  }

  const revoked = isAxiosError(error) && error.response?.status === 401;

  if (!needsConnect && !revoked) return null;

  if (revoked) {
    // The row this request read its token from: only that token failed.
    await invalidateJellyfinToken(user.id, user.jellyfinToken).catch((err) =>
      console.error('[api] Failed to drop a revoked Jellyfin token:', err),
    );
  }

  return NextResponse.json(
    {
      error: 'jellyfin_connect_required',
      message: 'Connect your Jellyfin account to watch.',
    },
    { status: 409 },
  );
}

/**
 * Jellyfin answered 401 to the server connection's own API key, which every
 * catalog read uses: an admin deleted or replaced the key Helprr was set up
 * with. Nothing works again until an admin enters a new one in Settings, so
 * this says so (409, which nothing retries) instead of a 500 whose Retry can
 * never help. A member's own token is not involved; that one is
 * `jellyfinConnectGateResponse`'s. Null for anything else.
 */
export function jellyfinApiKeyRejectedResponse(error: unknown): NextResponse | null {
  if (!isAxiosError(error) || error.response?.status !== 401) return null;
  console.error('[api] Jellyfin rejected the server API key');
  return NextResponse.json(
    {
      error: 'jellyfin_api_key_rejected',
      message: 'Jellyfin no longer accepts Helprr\'s API key.',
    },
    { status: 409 },
  );
}
