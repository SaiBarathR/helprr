import { QueryClient, QueryCache, MutationCache, isServer } from '@tanstack/react-query';
import { OFFLINE_MESSAGE, OfflineError } from '@/lib/network-error';
import { ApiError } from '@/lib/query-fetch';

// Canonical App Router pattern: a fresh client per request on the server, a
// stable singleton in the browser. We don't currently prefetch on the server
// (all consumers are 'use client' pages), so the server client is effectively
// unused — but keeping the split is correct and cheap.
function makeQueryClient() {
  return new QueryClient({
    // A session revoked mid-session returns 401 JSON from the API route; the
    // request proxy only redirects full navigations, not in-page
    // fetches. Catch it here so a revoked session redirects instead of leaving
    // the page stranded on an error.
    queryCache: new QueryCache({
      onError: (error) => {
        handleAuthError(error);
        reportRefusal(error);
      },
    }),
    // Same redirect for a 401 thrown by a mutation (a PUT/POST/DELETE after the
    // session was revoked): QueryCache.onError only covers reads, so without this
    // a write would just toast "failed" and strand the user on an authed page.
    // Mutations must throw an ApiError carrying the status for this to fire.
    mutationCache: new MutationCache({
      // Runs before the mutation's own onError, which is what shows the message.
      onError: (error) => {
        nameOfflineFailure(error);
        handleAuthError(error);
        reportRefusal(error);
      },
    }),
    defaultOptions: {
      queries: {
        staleTime: 30_000, // baseline; reference hooks raise this, live hooks lower it
        gcTime: 5 * 60_000, // keep data warm so back-navigation paints from cache
        refetchOnWindowFocus: false, // iOS PWA focus churn would hammer the *arr instances
        refetchOnReconnect: false, // QueryProvider bounds and prioritizes reconnect reads.
        // Local *arr — fast-fail, one retry. Never retry a refusal or other
        // client error (401 redirects above; a 403 or 404 answers the same
        // twice), only a timeout or rate limit among the 4xx.
        retry: (count, error) => !isFinalClientError(error) && count < 1,
      },
      // 'always': by default an action tapped offline waits without a word and is
      // sent on its own when the connection returns, a confirmed delete included.
      mutations: { retry: 0, networkMode: 'always' },
    },
  });
}

/** Sent on window when the server answers 403: what this user may do may have changed since the page loaded. */
export const REQUEST_REFUSED = 'helprr:request-refused';

function reportRefusal(error: unknown) {
  if (error instanceof ApiError && error.status === 403 && typeof window !== 'undefined') {
    window.dispatchEvent(new Event(REQUEST_REFUSED));
  }
}

/** The browser's own text for a request that never left ("Load failed") says nothing useful offline. */
function nameOfflineFailure(error: unknown) {
  const unsent = error instanceof TypeError && typeof navigator !== 'undefined' && navigator.onLine === false;
  if (unsent || error instanceof OfflineError) error.message = OFFLINE_MESSAGE;
}

/**
 * A client error asking again won't change (a refusal, not found, a conflict):
 * no automatic retry, and no Retry button. A timeout (408) or rate limit (429)
 * is worth another try.
 */
export function isFinalClientError(error: unknown): boolean {
  return error instanceof ApiError && error.status >= 400 && error.status < 500
    && error.status !== 408 && error.status !== 429;
}

let redirectingToLogin = false;
// Requests that may end this session (deferLoginRedirect) and whether a 401
// came while one ran.
let loginRedirectDeferrals = 0;
let deferredLoginRedirect = false;

// Exported so imperative fetches that don't flow through useQuery/useMutation
// (e.g. infinite-scroll "load more" paginators) can honor the same 401→/login
// redirect invariant: call this in their catch with the thrown ApiError.
export function handleAuthError(error: unknown) {
  if (!(error instanceof ApiError) || error.status !== 401) return;
  if (typeof window === 'undefined') return;
  if (loginRedirectDeferrals > 0) {
    deferredLoginRedirect = true;
    return;
  }
  redirectToLogin();
}

function redirectToLogin() {
  // Already on /login (or mid-redirect) — don't loop.
  if (redirectingToLogin || window.location.pathname.startsWith('/login')) return;
  redirectingToLogin = true;
  // Preserve the full location (path + query + hash) so the user lands back on
  // the exact view — filters/state live in search/hash, not just the pathname.
  const next = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  // A full document load on purpose: this runs outside React (no router), and a
  // dead session must drop every cached query and in-memory store with it.
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination
  window.location.assign(`/login?next=${encodeURIComponent(next)}`);
}

/**
 * Called when this browser's session has ended on purpose (sign-out, revoking
 * the current session). Queries that refetch with the dead cookie must not
 * jump to Login while the user-scoped caches are still being cleared; the
 * caller navigates once the clear has finished.
 */
export function holdLoginRedirect(): void {
  redirectingToLogin = true;
}

/** For tests that run several cases in one module: forget redirects, holds and deferrals. */
export function resetLoginRedirect(): void {
  redirectingToLogin = false;
  loginRedirectDeferrals = 0;
  deferredLoginRedirect = false;
}

/**
 * For a request that may end this browser's session (a settings import that
 * changes the importer's account): a 401 that arrives while it runs waits,
 * so it cannot load Login and abort the request before its answer is shown.
 * The returned release (safe to call twice) goes to Login then for a 401 that
 * came meanwhile, unless holdLoginRedirect was called first.
 */
export function deferLoginRedirect(): () => void {
  loginRedirectDeferrals += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    loginRedirectDeferrals -= 1;
    if (loginRedirectDeferrals > 0 || !deferredLoginRedirect) return;
    deferredLoginRedirect = false;
    if (typeof window !== 'undefined') redirectToLogin();
  };
}

let browserQueryClient: QueryClient | undefined;

export function getQueryClient(): QueryClient {
  if (isServer) return makeQueryClient();
  return (browserQueryClient ??= makeQueryClient());
}
